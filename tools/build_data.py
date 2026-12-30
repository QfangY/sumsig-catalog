"""SUMSIG 产品目录站点 —— 数据构建脚本

把工作目录下的 xlsx / pdf 源文件转换为网页可直接使用的静态资源：
  data/manifest.json          总索引（侧边栏结构）
  data/tables/<book>/<sheet>.json  工作表数据
  data/pdf/<id>.json          单个 PDF 的页面尺寸与文字层
  data/search.json            全局搜索索引
  media/products/<hash>.webp  表格内嵌产品图
  media/pdf/<id>/<nnn>.webp   PDF 逐页图片

用法:
  python tools/build_data.py tables     # 只处理 xlsx
  python tools/build_data.py pdf        # 只处理 pdf
  python tools/build_data.py all
"""
from __future__ import annotations

import hashlib
import html
import io
import json
import os
import re
import sys
import time
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"
MEDIA = ROOT / "media"

BOOKS = [
    ("sumsig", "SUMSIG.xlsx", "SUMSIG 建材"),
    ("lihui", "LIHUI.xlsx", "LIHUI 水电材料"),
    ("furniture", "Furniture Catalog - Product List.xlsx", "Furniture Catalog 产品清单"),
]
PDF_GROUP_ID = "home"
PDF_GROUP_TITLE = "Furniture Gallery"

PDF_WIDTH = 1800      # 页面渲染宽度（像素）
PDF_QUALITY = 74
IMG_MAX_W = 1000      # 表格产品图最大宽度
IMG_QUALITY = 78


# ---------------------------------------------------------------- 工具函数
def slug(text: str) -> str:
    s = re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")
    return s or "item"


def xml_unescape(s: str) -> str:
    return html.unescape(s)


def rels_of(z: zipfile.ZipFile, path: str) -> dict[str, str]:
    """读取某个 part 的 .rels 文件，返回 rId -> 目标绝对 part 路径。"""
    p = Path(path)
    rel_path = str(p.parent / "_rels" / (p.name + ".rels")).replace("\\", "/")
    try:
        xml = z.read(rel_path).decode("utf-8", "ignore")
    except KeyError:
        return {}
    base = p.parent
    out = {}
    for tag in re.findall(r"<Relationship\b[^>]*>", xml):
        rid = re.search(r'Id="([^"]+)"', tag)
        tgt = re.search(r'Target="([^"]+)"', tag)
        if not rid or not tgt:
            continue
        target = tgt.group(1)
        if target.startswith("/"):
            full = target.lstrip("/")
        else:
            full = str((base / target)).replace("\\", "/")
        # 规范化 ../ 片段
        parts: list[str] = []
        for seg in full.split("/"):
            if seg == "..":
                if parts:
                    parts.pop()
            elif seg not in ("", "."):
                parts.append(seg)
        out[rid.group(1)] = "/".join(parts)
    return out


def sheet_parts(z: zipfile.ZipFile) -> list[tuple[str, str]]:
    """返回 [(sheet 名称, sheet xml part 路径)]，顺序与工作簿一致。"""
    wb = z.read("xl/workbook.xml").decode("utf-8", "ignore")
    rels = rels_of(z, "xl/workbook.xml")
    out = []
    for tag in re.findall(r"<sheet\b[^>]*/>", wb):
        name = re.search(r'name="([^"]*)"', tag)
        rid = re.search(r'r:id="([^"]+)"', tag)
        if not name or not rid:
            continue
        part = rels.get(rid.group(1))
        if part:
            out.append((xml_unescape(name.group(1)), part))
    return out


def col_index(letters: str) -> int:
    n = 0
    for ch in letters:
        n = n * 26 + (ord(ch) - 64)
    return n - 1


# ------------------------------------------------- 图片：浮动 drawing 锚点
def drawing_images(z: zipfile.ZipFile, sheet_path: str) -> dict[tuple[int, int], list[str]]:
    """返回 {(row, col): [xl/media/... 路径]}（0 基）。"""
    rels = rels_of(z, sheet_path)
    drawings = []
    for rid, target in rels.items():
        if "drawings/drawing" in target:
            drawings.append(target)
    if not drawings:
        # sheet 自身 rels 也可能没有，尝试从 workbook 关系推断
        return {}
    out: dict[tuple[int, int], list[str]] = {}
    for dpath in drawings:
        try:
            xml = z.read(dpath).decode("utf-8", "ignore")
        except KeyError:
            continue
        drels = rels_of(z, dpath)
        anchors = re.findall(r"<(?:xdr:)?twoCellAnchor\b.*?</(?:xdr:)?twoCellAnchor>", xml, re.S)
        anchors += re.findall(r"<(?:xdr:)?oneCellAnchor\b.*?</(?:xdr:)?oneCellAnchor>", xml, re.S)
        for a in anchors:
            frm = re.search(
                r"<(?:xdr:)?from>\s*<(?:xdr:)?col>(\d+)</(?:xdr:)?col>.*?<(?:xdr:)?row>(\d+)</(?:xdr:)?row>", a, re.S
            )
            embed = re.search(r'r:embed="([^"]+)"', a)
            if not frm or not embed:
                continue
            media = drels.get(embed.group(1))
            if not media:
                continue
            key = (int(frm.group(2)), int(frm.group(1)))
            out.setdefault(key, []).append(media)
    return out


# --------------------------------------------- 图片：单元格内嵌（richValue）
class RichImages:
    """解析 Excel 365 / WPS 的「置于单元格内图片」映射链。"""

    def __init__(self, z: zipfile.ZipFile):
        self.ok = True
        try:
            md = z.read("xl/metadata.xml").decode("utf-8", "ignore")
            rv = z.read("xl/richData/rdrichvalue.xml").decode("utf-8", "ignore")
            rr = z.read("xl/richData/richValueRel.xml").decode("utf-8", "ignore")
            rr_rels = rels_of(z, "xl/richData/richValueRel.xml")
        except KeyError:
            self.ok = False
            return

        fut_match = re.search(r'<futureMetadata name="XLRICHVALUE"[^>]*>(.*?)</futureMetadata>', md, re.S)
        self.future = [int(x) for x in re.findall(r'<xlrd:rvb i="(\d+)"', fut_match.group(1))] if fut_match else []

        vm_match = re.search(r"<valueMetadata\b[^>]*>(.*?)</valueMetadata>", md, re.S)
        self.value_bks = re.findall(r"<bk>(.*?)</bk>", vm_match.group(1), re.S) if vm_match else []

        self.rich = []
        for rvx in re.findall(r"<rv\b[^>]*>(.*?)</rv>", rv, re.S):
            vs = re.findall(r"<v>([^<]*)</v>", rvx)
            self.rich.append(int(vs[0]) if vs else -1)

        self.rel_ids = re.findall(r'<rel r:id="([^"]+)"/>', rr)
        self.rel_rels = rr_rels

    def resolve(self, vm: int) -> str | None:
        if not self.ok or vm < 1 or vm > len(self.value_bks):
            return None
        m = re.search(r'<rc[^>]*v="(\d+)"', self.value_bks[vm - 1])
        if not m:
            return None
        idx = int(m.group(1))
        if idx >= len(self.future):
            return None
        ri = self.future[idx]
        if ri < 0 or ri >= len(self.rich):
            return None
        rel_idx = self.rich[ri]
        if rel_idx < 0 or rel_idx >= len(self.rel_ids):
            return None
        return self.rel_rels.get(self.rel_ids[rel_idx])


def cell_images(z: zipfile.ZipFile, sheet_path: str, rich: RichImages) -> dict[tuple[int, int], list[str]]:
    try:
        xml = z.read(sheet_path).decode("utf-8", "ignore")
    except KeyError:
        return {}
    out: dict[tuple[int, int], list[str]] = {}
    for m in re.finditer(r'<c r="([A-Z]+)(\d+)"[^>]*\bvm="(\d+)"', xml):
        media = rich.resolve(int(m.group(3)))
        if media:
            key = (int(m.group(2)) - 1, col_index(m.group(1)))
            out.setdefault(key, []).append(media)
    return out


# ------------------------------------------------------------ 图片输出
class ImageSink:
    """把 xlsx 内嵌图片转成 WebP，按内容哈希去重。"""

    def __init__(self, z: zipfile.ZipFile):
        self.z = z
        self.cache: dict[str, str] = {}
        self.written = 0
        self.saved = 0

    def emit(self, media_path: str) -> str | None:
        if media_path in self.cache:
            return self.cache[media_path]
        try:
            raw = self.z.read(media_path)
        except KeyError:
            return None
        key = hashlib.sha1(raw).hexdigest()[:12]
        rel = f"media/products/{key}.webp"
        dest = ROOT / rel
        self.cache[media_path] = rel
        if dest.exists():
            return rel
        try:
            from PIL import Image

            im = Image.open(io.BytesIO(raw))
            im.load()
            if im.mode in ("RGBA", "LA", "P"):
                im = im.convert("RGBA")
                bg = Image.new("RGB", im.size, (255, 255, 255))
                bg.paste(im, mask=im.split()[-1])
                im = bg
            else:
                im = im.convert("RGB")
            if im.width > IMG_MAX_W:
                h = round(im.height * IMG_MAX_W / im.width)
                im = im.resize((IMG_MAX_W, h), Image.LANCZOS)
            dest.parent.mkdir(parents=True, exist_ok=True)
            im.save(dest, "WEBP", quality=IMG_QUALITY, method=5)
            self.written += 1
            return rel
        except Exception as exc:  # noqa: BLE001
            print(f"    ! 图片转换失败 {media_path}: {exc}")
            return None


# ---------------------------------------------------------------- 表格
def build_tables() -> dict:
    import openpyxl

    books_out = []
    search_tables = []
    for book_id, filename, title in BOOKS:
        src = ROOT / filename
        if not src.exists():
            print(f"!! 缺少 {filename}")
            continue
        t0 = time.time()
        print(f"\n== {title} ({filename})")
        z = zipfile.ZipFile(src)
        rich = RichImages(z)
        sink = ImageSink(z)
        parts = dict(sheet_parts(z))
        wb = openpyxl.load_workbook(src, read_only=True, data_only=True)

        sheets_out = []
        used: dict[str, int] = {}
        for sheet_name in wb.sheetnames:
            ws = wb[sheet_name]
            part = parts.get(sheet_name)
            floats = drawing_images(z, part) if part else {}
            cells = cell_images(z, part, rich) if part else {}
            merged: dict[tuple[int, int], list[str]] = {}
            for src_map in (floats, cells):
                for key, items in src_map.items():
                    merged.setdefault(key, []).extend(items)

            raw_rows = []
            for row in ws.iter_rows(values_only=True):
                raw_rows.append(list(row))
            # 去掉尾部全空行
            while raw_rows and all(v is None or str(v).strip() == "" for v in raw_rows[-1]):
                raw_rows.pop()
            if not raw_rows:
                sheets_out.append({"id": slug(sheet_name), "name": sheet_name, "rows": 0, "columns": [], "images": 0})
                continue

            header = [str(v).strip() if v is not None else "" for v in raw_rows[0]]
            width = max(len(header), max((len(r) for r in raw_rows), default=0))
            header += [""] * (width - len(header))
            columns = []
            for i, label in enumerate(header):
                columns.append({"label": label or f"列 {i + 1}", "image": "image" in label.lower()})

            rows = []
            for r_i, raw in enumerate(raw_rows[1:], start=1):  # 1 基数据行号（Excel 行 - 1）
                vals = []
                for c_i in range(width):
                    v = raw[c_i] if c_i < len(raw) else None
                    if v is None:
                        vals.append("")
                    elif isinstance(v, float) and v.is_integer():
                        vals.append(str(int(v)))
                    elif isinstance(v, str) and v.startswith("#"):
                        vals.append("")
                    else:
                        vals.append(str(v).strip())
                if not any(vals):
                    continue
                imgs: dict[str, list[str]] = {}
                for c_i in range(width):
                    media = merged.get((r_i, c_i))
                    if not media:
                        continue
                    saved = [p for p in (sink.emit(m) for m in media) if p]
                    if saved:
                        imgs[str(c_i)] = saved
                rows.append({"c": vals, "i": imgs})

            sid = slug(sheet_name)
            if sid in used:
                used[sid] += 1
                sid = f"{sid}-{used[sid]}"
            else:
                used[sid] = 0

            payload = {
                "book": book_id,
                "bookTitle": title,
                "name": sheet_name,
                "columns": columns,
                "rows": rows,
            }
            out_dir = DATA / "tables" / book_id
            out_dir.mkdir(parents=True, exist_ok=True)
            (out_dir / f"{sid}.json").write_text(
                json.dumps(payload, ensure_ascii=False, separators=(",", ":")), encoding="utf-8"
            )

            img_count = sum(len(v) for r in rows for v in r["i"].values())
            sheets_out.append(
                {"id": sid, "name": sheet_name, "rows": len(rows), "images": img_count, "columns": columns}
            )
            # 搜索项：产品名 + 规格
            for idx, r in enumerate(rows):
                text = " ".join(v for v in r["c"] if v)
                search_tables.append(
                    {"b": book_id, "s": sid, "sn": sheet_name, "r": idx, "t": text}
                )
            print(f"   {sheet_name:<28} 行 {len(rows):>4}  图 {img_count:>4}")
        wb.close()
        z.close()
        books_out.append({"id": book_id, "title": title, "file": filename, "kind": "table", "sheets": sheets_out})
        print(f"   用时 {time.time() - t0:.1f}s，导出图片 {sink.written} 张")
    return {"books": books_out, "search": search_tables}


# ---------------------------------------------------------------- PDF
def build_pdfs() -> dict:
    import pymupdf
    from PIL import Image

    pdfs = sorted(p for p in ROOT.glob("*.pdf"))
    out_list = []
    search_pages = []
    for src in pdfs:
        pid = slug(src.stem)
        t0 = time.time()
        doc = pymupdf.open(src)
        out_dir = MEDIA / "pdf" / pid
        out_dir.mkdir(parents=True, exist_ok=True)
        pages_meta = []
        existing = sorted(out_dir.glob("*.webp"))
        reuse = len(existing) == len(doc)
        for i, page in enumerate(doc):
            fname = f"{i + 1:03d}.webp"
            dest = out_dir / fname
            text = re.sub(r"\s+", " ", page.get_text()).strip()
            if not reuse:
                scale = PDF_WIDTH / page.rect.width
                pix = page.get_pixmap(matrix=pymupdf.Matrix(scale, scale), alpha=False)
                im = Image.open(io.BytesIO(pix.tobytes("png"))).convert("RGB")
                im.save(dest, "WEBP", quality=PDF_QUALITY, method=4)
            pages_meta.append({"n": i + 1, "w": round(page.rect.width), "h": round(page.rect.height), "t": text[:600]})
            search_pages.append({"p": pid, "pn": src.stem, "n": i + 1, "t": text[:600]})
            if (i + 1) % 25 == 0:
                print(f"   {src.stem}: {i + 1}/{len(doc)} 页  {time.time() - t0:.0f}s", flush=True)
        total_bytes = sum(f.stat().st_size for f in out_dir.glob("*.webp"))
        payload = {
            "id": pid,
            "name": src.stem,
            "file": src.name,
            "count": len(pages_meta),
            "pages": pages_meta,
        }
        (DATA / "pdf").mkdir(parents=True, exist_ok=True)
        (DATA / "pdf" / f"{pid}.json").write_text(
            json.dumps(payload, ensure_ascii=False, separators=(",", ":")), encoding="utf-8"
        )
        out_list.append(
            {
                "id": pid,
                "name": src.stem,
                "count": len(pages_meta),
                "bytes": total_bytes,
                "w": pages_meta[0]["w"] if pages_meta else 0,
                "h": pages_meta[0]["h"] if pages_meta else 0,
            }
        )
        doc.close()
        print(f"== PDF {src.stem}: {len(pages_meta)} 页, {total_bytes / 1048576:.1f}MB, {time.time() - t0:.0f}s")
    return {"pdfs": out_list, "search": search_pages}


def main():
    mode = sys.argv[1] if len(sys.argv) > 1 else "all"
    DATA.mkdir(parents=True, exist_ok=True)
    start = time.time()

    tables = build_tables() if mode in ("all", "tables") else {"books": [], "search": []}
    pdfs = build_pdfs() if mode in ("all", "pdf") else {"pdfs": [], "search": []}

    manifest_path = DATA / "manifest.json"
    old = {}
    if manifest_path.exists():
        try:
            old = json.loads(manifest_path.read_text(encoding="utf-8"))
        except json.JSONDecodeError:
            old = {}

    # 搜索索引分开重建，另一部分从既有 search.json 继承，避免只跑单一模式时被清空
    old_search = {}
    search_path = DATA / "search.json"
    if search_path.exists():
        try:
            old_search = json.loads(search_path.read_text(encoding="utf-8"))
        except json.JSONDecodeError:
            old_search = {}

    old_groups = old.get("groups", [])
    old_pdf = next((g for g in old_groups if g.get("kind") == "pdf"), {}).get("sheets", [])
    books = tables["books"] or [g for g in old_groups if g.get("kind") == "table"]
    pdf_list = pdfs["pdfs"] or old_pdf

    groups = list(books)
    if pdf_list:
        groups.append(
            {"id": PDF_GROUP_ID, "title": PDF_GROUP_TITLE, "kind": "pdf", "sheets": pdf_list}
        )

    manifest = {"generated": time.strftime("%Y-%m-%d %H:%M"), "groups": groups}
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=1), encoding="utf-8")

    search = {
        "tables": tables["search"] or old_search.get("tables", []),
        "pages": pdfs["search"] or old_search.get("pages", []),
    }
    (DATA / "search.json").write_text(
        json.dumps(search, ensure_ascii=False, separators=(",", ":")), encoding="utf-8"
    )
    print(f"\n完成，总用时 {time.time() - start:.0f}s")


if __name__ == "__main__":
    main()
