// Official 2022 年版 义务教育课程标准 PDFs on moe.gov.cn (the same files StandardDetailPage links as 「打开官方 PDF」,
// from field_provenance.standard.source_ref.url in public/data/by_subject/*.json).
//
// offset: the v2 data's `pages` are the printed page numbers of the 2025-revision scans; the official PDF carries a
//   4-page front matter (cover, 印发通知, 目录 ...), so PDF page = printed page + offset.
//   An offset may also be a piecewise list [[fromPrinted, toPrinted, offset], ...].
//
// Checked 2026-12-11 with scripts/standards/check-pdf-pages.mjs: the PDFs are scans, so they were OCR'd (macOS Vision, 2x) and
// 45-74 要点 per subject, spread over the whole book, were matched to the PDF page holding most of their text.
// Samples at offset 4: arts 46/46, chinese 43/45, it 72/74, science 44/45, pe 41/45, math 31/46. Every miss is one page
// off except a few OCR slips (the table's text repeats). 数学 printed pp.57-77 (学段 3-4, where the 2025 revision re-set
// the text) land on 4 or 5 for the same printed page, so a 数学 link from there can be one page early.
// These are the 2022 PDFs; sentences the 2025 revision changed (check.status 'revised') are not in them word for word.
//
// Not listed (no official 2022 PDF url in the repo's data): english, labor, morality_law, and the 2017 senior subjects.
// moe.gov.cn answers https with a 302 to http://; the #page= fragment survives it.
const BASE = 'https://www.moe.gov.cn/srcsite/A26/s8001/202204/'

export const STANDARD_PDFS = {
    arts: { url: `${BASE}W020220420582364678888.pdf`, offset: 4 },
    chinese: { url: `${BASE}W020220420582344386456.pdf`, offset: 4 },
    it: { url: `${BASE}W020220420582361024968.pdf`, offset: 4 },
    math: { url: `${BASE}W020220510531636118932.pdf`, offset: 4 },
    pe: { url: `${BASE}W020220420582362336303.pdf`, offset: 4 },
    science: { url: `${BASE}W020220420582355009892.pdf`, offset: 4 }
}

const offsetFor = (offset, page) => {
    if (typeof offset === 'number') return offset
    const row = (offset || []).find(([from, to]) => page >= from && page <= to)
    return row ? row[2] : undefined
}

// The link to printed page `page` (a number) of a subject's official PDF, or '' when the subject has no checked PDF.
export function standardPdfHref(slug, page) {
    const entry = STANDARD_PDFS[slug]
    const n = Number(page)
    if (!entry || !Number.isFinite(n) || n < 1) return ''
    const offset = offsetFor(entry.offset, n)
    return offset === undefined ? '' : `${entry.url}#page=${n + offset}`
}
