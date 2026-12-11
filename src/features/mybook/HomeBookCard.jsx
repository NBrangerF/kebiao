import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { trackUmamiEvent } from '../../observability/umamiTelemetry.js'
import { bookHref, loadAllBooks, loadedBooks } from './BookPicker.jsx'
import { bookFields, isPrepress, publisherOf, saveMyBook, useMyBook } from './myBook.js'
import styles from './HomeBookCard.module.css'

const enc = encodeURIComponent
const SUBJECT_ORDER = ['语文', '数学', '英语', '道德与法治', '科学', '物理', '化学', '生物学', '历史', '地理', '信息科技', '体育与健康', '艺术', '美术', '音乐', '劳动']
const STAGES = [{ name: '小学', test: grade => grade <= 6 }, { name: '初中', test: grade => grade >= 7 }]
const slotOf = book => `${book.grade}${book.volume}`
const slotName = book => `${book.grade} 年级${book.volume}`

/** The edition a teacher most likely has: the publisher she already uses, else the edition with most books in the subject (人教/统编 when they tie); a
 *  printed book before a pilot list, a current printing before a 印前样本 (the book page's edition switch does the rest). */
function defaultEdition(books, subject, slot, preferred) {
    const versions = books.filter(book => book.subject === subject && slotOf(book) === slot)
    const used = new Map()
    for (const book of books) if (book.subject === subject) used.set(book.edition_name, (used.get(book.edition_name) || 0) + 1)
    const rank = book => [Number(isPrepress(book.edition_name)), Number(book.platform_only), -Number(Boolean(preferred) && publisherOf(book.edition_name) === preferred), -(used.get(book.edition_name) || 0), Number(!/人教|统编/u.test(book.edition_name))]
    return [...versions].sort((a, b) => {
        const x = rank(a), y = rank(b)
        for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i] - y[i]
        return a.edition_name.localeCompare(b.edition_name, 'zh-CN')
    })[0] || null
}

/** The home page's first-screen card: 我的书 with a way straight into 备课, or a short three-select picker. */
export default function HomeBookCard({ className = '' }) {
    const myBook = useMyBook()
    const [changing, setChanging] = useState(false)
    const [books, setBooks] = useState(loadedBooks)
    const [stage, setStage] = useState('')
    const [subject, setSubject] = useState('')
    const [slot, setSlot] = useState('')

    useEffect(() => {
        let active = true
        loadAllBooks().then(value => { if (active) setBooks(value) }).catch(() => { if (active) setBooks([]) })
        return () => { active = false }
    }, [])

    const inStage = useMemo(() => {
        const rule = STAGES.find(item => item.name === stage)?.test
        return (books || []).filter(book => rule?.(book.grade))
    }, [books, stage])
    const subjects = useMemo(() => [...new Set(inStage.map(book => book.subject))].sort((a, b) => (SUBJECT_ORDER.indexOf(a) + 1 || 99) - (SUBJECT_ORDER.indexOf(b) + 1 || 99)), [inStage])
    const slots = useMemo(() => {
        const seen = new Map()
        for (const book of inStage) if (book.subject === subject && !seen.has(slotOf(book))) seen.set(slotOf(book), book)
        return [...seen.values()].sort((a, b) => a.grade - b.grade || a.volume.localeCompare(b.volume, 'zh-CN'))
    }, [inStage, subject])
    const chosen = subject && slot ? defaultEdition(books || [], subject, slot, myBook?.subject === subject ? publisherOf(myBook.edition_name) : '') : null

    const track = state => trackUmamiEvent('home_book_open', { state })

    if (myBook && !changing) {
        const lesson = myBook.lesson
        const platform = myBook.edition.startsWith('pf_')
        const name = myBook.grade ? `${myBook.subject} ${myBook.grade} 年级${myBook.volume || ''}` : myBook.title
        const prep = `/lesson-plan?subject=${enc(myBook.subject)}&edition=${enc(myBook.edition)}${lesson?.id ? `&lesson=${enc(lesson.id)}` : ''}`
        return (
            <section className={`${styles.card} ${className}`} style={{ '--c': myBook.color }} role="group" aria-label="我的教材">
                <p className={styles.label}>我的教材</p>
                <h2 className={styles.title}>{name}</h2>
                <p className={styles.meta}>{[myBook.edition_name, lesson?.title ? `上次备到「${lesson.title}」` : ''].filter(Boolean).join(' · ')}</p>
                <div className={styles.actions}>
                    {platform ? null : <Link className={styles.primary} to={prep} onClick={() => track('mybook')}>{lesson?.title ? '接着备课' : '用这本书备课'} →</Link>}
                    <Link className={platform ? styles.primary : styles.secondary} to={myBook.href} onClick={() => track('mybook')}>打开这本书</Link>
                    <button type="button" className={styles.change} onClick={() => setChanging(true)}>换一本</button>
                </div>
            </section>
        )
    }

    return (
        <section className={`${styles.card} ${className}`} role="group" aria-label="选一本教材">
            <p className={styles.label}>我的教材</p>
            <h2 className={styles.title}>选你在教的那本书</h2>
            <div className={styles.selects}>
                <label>
                    <span>学段</span>
                    <select value={stage} onChange={event => { setStage(event.target.value); setSubject(''); setSlot('') }} disabled={!books}>
                        <option value="">{books ? '选学段' : '载入中…'}</option>
                        {STAGES.map(item => <option key={item.name} value={item.name}>{item.name}</option>)}
                    </select>
                </label>
                <label>
                    <span>学科</span>
                    <select value={subject} onChange={event => { setSubject(event.target.value); setSlot('') }} disabled={!stage}>
                        <option value="">选学科</option>
                        {subjects.map(name => <option key={name} value={name}>{name}</option>)}
                    </select>
                </label>
                <label>
                    <span>年级（册）</span>
                    <select value={slot} onChange={event => setSlot(event.target.value)} disabled={!subject}>
                        <option value="">选年级</option>
                        {slots.map(book => <option key={slotOf(book)} value={slotOf(book)}>{slotName(book)}</option>)}
                    </select>
                </label>
            </div>
            <div className={styles.actions}>
                {chosen ? (
                    <Link className={styles.primary} to={bookHref(chosen)} onClick={() => { saveMyBook(bookFields(chosen)); track('picker') }}>打开 {chosen.subject} {slotName(chosen)} →</Link>
                ) : (
                    <span className={`${styles.primary} ${styles.off}`} aria-disabled="true">打开</span>
                )}
                {myBook ? <button type="button" className={styles.change} onClick={() => setChanging(false)}>不换了</button> : null}
            </div>
            <p className={styles.meta}>{chosen ? `${chosen.edition_name}；打开后可以换版本` : ''}</p>
        </section>
    )
}
