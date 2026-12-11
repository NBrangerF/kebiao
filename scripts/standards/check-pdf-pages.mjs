// Re-runnable check for src/data/standardPdfs.js: does printed page N of the v2 data (2025 revision scans)
// land on PDF page N+offset of the official 2022 PDF?  For each subject it takes 要点 sentences, finds the PDF
// pages that contain a verbatim chunk of them, and prints the offset (pdfPage - printedPage) per sample.
//
// usage: node scripts/standards/check-pdf-pages.mjs [--dir <pdf dir>] [--subject math] [--samples 40] [--probe]
// The official PDFs are scans without a text layer, so the page text comes from OCR: <dir>/<slug>.ocr.jsonl, made with
//   swiftc -O scripts/sources/pdf_ocr.swift -o pdf_ocr && ./pdf_ocr <dir>/<slug>.pdf --scale 2 > <dir>/<slug>.ocr.jsonl
// (about 1.3 s a page; download the PDF first with curl -L from the url in src/data/standardPdfs.js, 15-40 MB each,
// and delete PDFs and OCR output afterwards). If no .ocr.jsonl exists the embedded text layer is tried instead.
// --probe ignores the table and just measures offsets (used to build the table).
import { readFileSync, existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { STANDARD_PDFS } from '../../src/data/standardPdfs.js'

const args = process.argv.slice(2)
const opt = (name, fallback) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : fallback }
const dir = resolve(opt('dir', '.pdf-cache'))
const only = opt('subject', '')
const samples = Number(opt('samples', 40))
const probeMode = args.includes('--probe')

const norm = s => s.replace(/[\s　]+/g, '').replace(/[，。；：、！？“”‘’（）()《》〔〕[\]—\-·,.;:!?"']/g, '')

async function pdfPages(file) {
    const ocr = file.replace(/\.pdf$/, '.ocr.jsonl')
    if (existsSync(ocr)) {
        const rows = readFileSync(ocr, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l))
        const out = []
        for (const r of rows) out[r.page - 1] = norm(r.text)
        return Array.from(out, p => p || '')
    }
    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs')
    const doc = await pdfjs.getDocument({ data: new Uint8Array(readFileSync(file)), useSystemFonts: true, verbosity: 0 }).promise
    const pages = []
    for (let i = 1; i <= doc.numPages; i++) {
        const page = await doc.getPage(i)
        const content = await page.getTextContent()
        pages.push(norm(content.items.map(it => it.str).join('')))
        page.cleanup()
    }
    return pages
}

const median = a => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)]
const offsetFor = (entry, printed) => {
    if (typeof entry.offset === 'number') return entry.offset
    if (Array.isArray(entry.offset)) return (entry.offset.find(([from, to]) => printed >= from && printed <= to) || [])[2]
    return undefined
}

const slugs = probeMode ? ['arts', 'chinese', 'it', 'math', 'pe', 'science'] : Object.keys(STANDARD_PDFS)
let bad = 0
for (const slug of slugs) {
    if (only && slug !== only) continue
    const entry = STANDARD_PDFS[slug] || {}
    const file = resolve(dir, `${slug}.pdf`)
    if (!existsSync(file)) { console.log(`${slug}: no ${file}, skipped`); continue }
    const v2 = JSON.parse(readFileSync(resolve('data/v2/by_subject', `${slug}.json`), 'utf8'))
    const items = v2.standards.flatMap(s => s.indicators || []).filter(i => i.pages?.length && i.text)
    const pages = await pdfPages(file)
    const withText = pages.filter(p => p.length > 30).length
    console.log(`\n== ${slug}: ${pages.length} pdf pages (${withText} with text), ${items.length} 要点 with pages, table offset: ${JSON.stringify(entry.offset)}`)
    if (withText < pages.length / 2) { console.log('  PDF has no usable text layer'); bad++; continue }
    const step = Math.max(1, Math.floor(items.length / samples))
    const rows = []
    for (let k = 0; k < items.length; k += step) {
        const it = items[k]
        const text = norm(it.text)
        const printed = it.pages[0]
        // Score every PDF page by the share of the sentence's 4-character shingles it contains (robust to OCR slips);
        // the page(s) within 0.05 of the best score count as the hit, if that score is at least 0.5.
        const grams = new Set()
        for (let g = 0; g + 4 <= text.length; g++) grams.add(text.slice(g, g + 4))
        const scores = pages.map(p => { let c = 0; for (const g of grams) if (p.includes(g)) c++; return grams.size ? c / grams.size : 0 })
        const top = Math.max(...scores)
        const hits = top >= 0.5 ? scores.flatMap((s, i) => (s >= top - 0.05 ? [i + 1] : [])) : []
        rows.push({ code: it.code, printed, hits, offsets: hits.map(h => h - printed) })
    }
    const matched = rows.filter(r => r.hits.length)
    const want = r => offsetFor(entry, r.printed)
    const best = r => { const w = want(r); return w !== undefined && r.offsets.includes(w) ? w : r.offsets.reduce((a, b) => (Math.abs(a) < Math.abs(b) ? a : b)) }
    const offs = matched.map(best)
    const counts = {}
    offs.forEach(o => { counts[o] = (counts[o] || 0) + 1 })
    for (const r of rows) console.log(`  ${r.code.padEnd(18)} printed ${String(r.printed).padStart(3)} -> pdf ${r.hits.join(',') || '-'}  offset ${r.offsets.join(',') || '-'}`)
    console.log(`  matched ${matched.length}/${rows.length}; offset histogram ${JSON.stringify(counts)}; median ${offs.length ? median(offs) : 'n/a'}`)
    if (!probeMode) {
        const agree = matched.filter(r => r.offsets.includes(want(r))).length
        console.log(`  agree with table: ${agree}/${matched.length}`)
        if (agree < matched.length * 0.9) bad++
    }
}
process.exitCode = bad ? 1 : 0
