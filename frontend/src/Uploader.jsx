import { useEffect, useRef, useState } from 'react'
import { unzipSync } from 'fflate'
import { api, plural } from './api.js'

const CONCURRENCY = 4
const isPdf = (name) => /\.pdf$/i.test(name)
const isZip = (name) => /\.zip$/i.test(name)
const baseName = (path) => path.split('/').pop()
const sizeLabel = (bytes) => (bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`)

// ---- Collecting files from pickers, dropped folders and ZIPs ----

const readAllEntries = (reader) =>
  new Promise((resolve, reject) => {
    const all = []
    const next = () =>
      reader.readEntries((batch) => {
        if (!batch.length) return resolve(all)
        all.push(...batch)
        next()
      }, reject)
    next()
  })

async function walkEntry(entry, path = '') {
  if (entry.isFile) {
    const file = await new Promise((res, rej) => entry.file(res, rej))
    return [{ file, path: path + file.name }]
  }
  if (entry.isDirectory) {
    const children = await readAllEntries(entry.createReader())
    const nested = await Promise.all(children.map((c) => walkEntry(c, `${path}${entry.name}/`)))
    return nested.flat()
  }
  return []
}

async function filesFromDrop(dataTransfer) {
  const entries = [...dataTransfer.items]
    .map((item) => (item.webkitGetAsEntry ? item.webkitGetAsEntry() : null))
    .filter(Boolean)
  if (!entries.length) return [...dataTransfer.files].map((file) => ({ file, path: file.name }))
  return (await Promise.all(entries.map((e) => walkEntry(e)))).flat()
}

// Turn the raw picks into PDFs: open ZIPs, skip everything else.
async function expand(picked) {
  const pdfs = []
  let skipped = 0
  const badZips = []
  for (const { file, path } of picked) {
    if (baseName(path).startsWith('.')) continue // .DS_Store and similar
    if (isPdf(file.name)) {
      pdfs.push({ file, path })
    } else if (isZip(file.name)) {
      try {
        const contents = unzipSync(new Uint8Array(await file.arrayBuffer()), {
          filter: (f) => isPdf(f.name) && !f.name.startsWith('__MACOSX/') && !baseName(f.name).startsWith('._'),
        })
        Object.entries(contents).forEach(([inner, data]) =>
          pdfs.push({ file: new File([data], baseName(inner), { type: 'application/pdf' }), path: `${path}/${inner}` }),
        )
      } catch {
        badZips.push(file.name)
      }
    } else {
      skipped += 1
    }
  }
  return { pdfs, skipped, badZips }
}

// ---- Component ----

export default function Uploader({ ready, batches, view, refresh, notify }) {
  const [target, setTarget] = useState('')
  const [items, setItems] = useState([])
  const [drag, setDrag] = useState(false)
  const [preparing, setPreparing] = useState(false)
  const [showAll, setShowAll] = useState(false)
  const itemsRef = useRef([])
  const running = useRef(0)
  const sinceRefresh = useRef(0)
  const fileInput = useRef()
  const folderInput = useRef()

  // Default the target batch to the batch being viewed.
  useEffect(() => {
    if (typeof view === 'number') setTarget(String(view))
    else if (!target && batches[0]) setTarget(String(batches[0].id))
  }, [view, batches])

  const update = (key, patch) => {
    itemsRef.current = itemsRef.current.map((it) => (it.key === key ? { ...it, ...patch } : it))
    setItems(itemsRef.current)
  }

  const finishIfIdle = () => {
    const list = itemsRef.current
    if (running.current || list.some((it) => it.status === 'queued')) return
    sinceRefresh.current = 0
    refresh()
    const done = list.filter((it) => it.status === 'done').length
    const failed = list.filter((it) => it.status === 'error').length
    const dup = list.filter((it) => it.status === 'duplicate').length
    notify(
      `Upload finished: ${plural(done, 'document')} added` +
        (dup ? `, ${dup} already in the tool` : '') +
        (failed ? `, ${failed} failed (see the list to retry)` : '') + '.',
      failed ? 'error' : 'info',
    )
  }

  const pump = () => {
    while (running.current < CONCURRENCY) {
      const next = itemsRef.current.find((it) => it.status === 'queued')
      if (!next) break
      running.current += 1
      update(next.key, { status: 'uploading', message: '' })
      const form = new FormData()
      form.append('files', next.file)
      if (next.batchId) form.append('batch_id', next.batchId)
      api('/documents', { method: 'POST', body: form })
        .then(([res]) => {
          if (!res?.error) update(next.key, { status: 'done', message: '' })
          else if (/already uploaded/i.test(res.error)) update(next.key, { status: 'duplicate', message: res.error })
          else update(next.key, { status: 'error', message: res.error })
        })
        .catch((e) => update(next.key, { status: 'error', message: e.message }))
        .finally(() => {
          running.current -= 1
          // Show new documents in the table as they arrive, without hammering the API.
          if (++sinceRefresh.current >= 10) {
            sinceRefresh.current = 0
            refresh()
          }
          pump()
          finishIfIdle()
        })
    }
  }

  const enqueue = async (picked) => {
    setPreparing(true)
    try {
      const { pdfs, skipped, badZips } = await expand(picked)
      if (badZips.length) notify(`Couldn't open ${badZips.join(', ')}. Is it a valid ZIP file?`, 'error')
      if (!pdfs.length) {
        if (!badZips.length) notify('No PDF files found in what you chose.', 'error')
        return
      }
      if (skipped) notify(`${plural(skipped, 'file')} skipped because they aren't PDFs.`)
      const batchId = target || null
      const stamp = Date.now()
      const fresh = pdfs.map(({ file, path }, i) => ({
        key: `${stamp}-${i}`, file, name: file.name, path, size: file.size, batchId, status: 'queued', message: '',
      }))
      // Clear out finished rows from an earlier upload so the list stays about this one.
      const active = itemsRef.current.some((it) => it.status === 'queued' || it.status === 'uploading')
      itemsRef.current = [...(active ? itemsRef.current : []), ...fresh]
      setItems(itemsRef.current)
      pump()
    } finally {
      setPreparing(false)
      if (fileInput.current) fileInput.current.value = ''
      if (folderInput.current) folderInput.current.value = ''
    }
  }

  const retryFailed = () => {
    itemsRef.current = itemsRef.current.map((it) => (it.status === 'error' ? { ...it, status: 'queued', message: '' } : it))
    setItems(itemsRef.current)
    pump()
  }

  const clear = () => {
    itemsRef.current = []
    setItems([])
  }

  const count = (s) => items.filter((it) => it.status === s).length
  const total = items.length
  const finished = count('done') + count('duplicate') + count('error')
  const active = count('queued') + count('uploading') > 0
  const failed = count('error')
  const pct = total ? Math.round((finished / total) * 100) : 0
  const visible = showAll ? items : items.filter((it) => it.status !== 'done')

  const fromInput = (fileList) => enqueue([...fileList].map((file) => ({ file, path: file.webkitRelativePath || file.name })))

  return (
    <>
      <div
        className={`drop ${drag ? 'over' : ''} ${preparing ? 'busy' : ''}`}
        onDragOver={(e) => { e.preventDefault(); setDrag(true) }}
        onDragLeave={() => setDrag(false)}
        onDrop={async (e) => {
          e.preventDefault()
          setDrag(false)
          if (!ready) return notify('Still loading your batches. Try again in a moment.', 'error')
          enqueue(await filesFromDrop(e.dataTransfer))
        }}
      >
        <input ref={fileInput} type="file" accept=".pdf,.zip,application/pdf,application/zip" multiple hidden onChange={(e) => fromInput(e.target.files)} />
        <input ref={folderInput} type="file" webkitdirectory="" directory="" multiple hidden onChange={(e) => fromInput(e.target.files)} />
        <strong>{!ready ? 'Loading…' : preparing ? 'Collecting files…' : 'Drop JV PDFs, folders or ZIP files here'}</strong>
        <span className="muted small">Upload as many as you like. Subfolders are included and PDFs inside ZIP files are extracted.</span>
        <div className="drop-row">
          <button className="primary" disabled={preparing || !ready} onClick={() => fileInput.current.click()}>Choose files…</button>
          <button disabled={preparing || !ready} onClick={() => folderInput.current.click()}>Choose folder…</button>
          <label className="inline">
            Add to batch
            <select value={target} onChange={(e) => setTarget(e.target.value)}>
              {batches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
              <option value="">Unassigned</option>
            </select>
          </label>
        </div>
      </div>

      {total > 0 && (
        <div className="card queue">
          <div className="queue-head">
            <div>
              <strong>{active ? `Uploading ${finished} of ${total}…` : `Upload finished: ${finished} of ${total}`}</strong>
              <span className="muted small">
                {' '}· {count('done')} added
                {count('duplicate') ? ` · ${count('duplicate')} already in the tool` : ''}
                {failed ? ` · ${failed} failed` : ''}
              </span>
            </div>
            <div className="actions">
              {failed > 0 && !active && <button onClick={retryFailed}>Retry failed ({failed})</button>}
              <button onClick={() => setShowAll(!showAll)}>{showAll ? 'Hide added files' : `Show all ${total} files`}</button>
              {!active && <button onClick={clear}>Clear</button>}
            </div>
          </div>
          <div className="bar" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
            <div className={`bar-fill ${failed ? 'has-errors' : ''}`} style={{ width: `${pct}%` }} />
          </div>
          {visible.length > 0 && (
            <ul className="queue-list">
              {visible.map((it) => (
                <li key={it.key}>
                  <span className={`q-status ${it.status}`}>
                    {{ queued: 'Waiting', uploading: 'Reading…', done: 'Added', duplicate: 'Already in tool', error: 'Failed' }[it.status]}
                  </span>
                  <span className="q-name" title={it.path}>{it.path}</span>
                  <span className="muted small">{sizeLabel(it.size)}</span>
                  {it.message && <span className={`q-msg ${it.status}`}>{it.message}</span>}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </>
  )
}
