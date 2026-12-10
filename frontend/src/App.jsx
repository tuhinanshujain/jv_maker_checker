import { useEffect, useMemo, useRef, useState } from 'react'

const PW_KEY = 'jv-maker-checker-password'
let onAuthRequired = () => {}

const api = async (path, opts = {}) => {
  const headers = { ...(opts.headers || {}), 'X-App-Password': localStorage.getItem(PW_KEY) || '' }
  const res = await fetch(`/api${path}`, { ...opts, headers })
  const body = await res.json().catch(() => ({}))
  if (res.status === 401) {
    onAuthRequired()
    throw new Error('Password required.')
  }
  if (res.status === 413) throw new Error('File is too large to upload (limit is about 4.5 MB per file).')
  if (!res.ok) throw new Error(body.detail || `Request failed (${res.status})`)
  return body
}

function Login({ onDone }) {
  const [pw, setPw] = useState('')
  const [error, setError] = useState('')
  const submit = async (e) => {
    e.preventDefault()
    localStorage.setItem(PW_KEY, pw)
    try {
      await api('/session')
      onDone()
    } catch {
      setError('That password is not correct.')
    }
  }
  return (
    <div className="overlay solid">
      <form className="dialog" onSubmit={submit}>
        <h3>JV Maker-Checker</h3>
        <p className="muted">Enter the team password to continue.</p>
        <label>Password<input type="password" autoFocus value={pw} onChange={(e) => { setPw(e.target.value); setError('') }} /></label>
        {error && <div className="issue">{error}</div>}
        <div className="actions end"><button className="primary" type="submit">Open</button></div>
      </form>
    </div>
  )
}
const json = (method, data) => ({
  method,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(data),
})

const fmt = (iso) =>
  iso
    ? new Date(iso).toLocaleString('en-IN', {
        day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit',
      })
    : '—'

const personName = (name, display) => display || name || null
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`

// view: 'all' | 'none' | batch id (number)
export default function App() {
  const [view, setView] = useState('all')
  const [batchInfo, setBatchInfo] = useState({ batches: [], unassigned_count: 0, total_count: 0 })
  const [docs, setDocs] = useState([])
  const [people, setPeople] = useState([])
  const [toast, setToast] = useState(null)
  const [newBatch, setNewBatch] = useState(null) // { moveIds: [] } when the dialog is open
  const [locked, setLocked] = useState(false)
  onAuthRequired = () => setLocked(true)

  const batches = batchInfo.batches
  const batch = typeof view === 'number' ? batches.find((b) => b.id === view) : null

  const notify = (msg, kind = 'info') => {
    setToast({ msg, kind })
    clearTimeout(notify.t)
    notify.t = setTimeout(() => setToast(null), 6000)
  }

  const refresh = async (v = view) => {
    try {
      const [b, d, p] = await Promise.all([
        api('/batches'),
        api(`/documents?batch=${v}`),
        typeof v === 'number' ? api(`/batches/${v}/people`) : Promise.resolve([]),
      ])
      setBatchInfo(b)
      setDocs(d)
      setPeople(p)
      if (typeof v === 'number' && !b.batches.some((x) => x.id === v)) open('all')
    } catch (e) {
      if (e.message !== 'Password required.') notify(`Couldn't load data: ${e.message}`, 'error')
    }
  }
  const open = (v) => {
    setView(v)
    refresh(v)
  }
  useEffect(() => { refresh() }, [])

  const counts = useMemo(() => {
    const c = { total: docs.length, Matched: 0, 'Not Matched': 0, Incomplete: 0 }
    docs.forEach((d) => (c[d.status] += 1))
    return c
  }, [docs])

  if (locked) return <Login onDone={() => { setLocked(false); refresh() }} />

  const title = batch ? batch.name : view === 'none' ? 'Unassigned documents' : 'All documents'

  return (
    <div className="app">
      <header>
        <div>
          <h1>JV Maker-Checker</h1>
          <p className="muted">Checks each JV's Prepared and Reviewed stamps against the approved names for its batch.</p>
        </div>
      </header>

      <div className="layout">
        <aside>
          <button className={`side-item ${view === 'all' ? 'active' : ''}`} onClick={() => open('all')}>
            <span>All documents</span><span className="count">{batchInfo.total_count}</span>
          </button>
          {batchInfo.unassigned_count > 0 && (
            <button className={`side-item ${view === 'none' ? 'active' : ''}`} onClick={() => open('none')}>
              <span>Unassigned</span><span className="count warn">{batchInfo.unassigned_count}</span>
            </button>
          )}
          <div className="side-label">Batches</div>
          {batches.map((b) => (
            <button key={b.id} className={`side-item ${view === b.id ? 'active' : ''}`} onClick={() => open(b.id)}>
              <span>
                <span className="side-name">{b.name}</span>
                <span className="sub">{b.preparer_count} preparers · {b.reviewer_count} reviewers</span>
              </span>
              <span className="count">{b.document_count}</span>
            </button>
          ))}
          <button className="side-new" onClick={() => setNewBatch({ moveIds: [] })}>+ New batch</button>
        </aside>

        <main>
          <div className="view-head">
            <div>
              <h2>{title}</h2>
              {batch?.description && <p className="muted">{batch.description}</p>}
            </div>
            <div className="stats">
              <Stat label="Documents" value={counts.total} />
              <Stat label="Matched" value={counts.Matched} tone="ok" />
              <Stat label="Not matched" value={counts['Not Matched']} tone="bad" />
              <Stat label="Incomplete" value={counts.Incomplete} tone="warn" />
            </div>
          </div>

          {batch && (
            <BatchPanel key={batch.id} batch={batch} people={people} refresh={refresh} notify={notify} afterDelete={() => open('all')} />
          )}

          <Documents
            key={String(view)}
            view={view}
            docs={docs}
            batches={batches}
            refresh={refresh}
            notify={notify}
            onNewBatch={(ids) => setNewBatch({ moveIds: ids })}
          />
        </main>
      </div>

      {newBatch && (
        <NewBatchDialog
          batches={batches}
          moveIds={newBatch.moveIds}
          onClose={() => setNewBatch(null)}
          onCreated={(b) => {
            setNewBatch(null)
            notify(`Batch "${b.name}" created.${newBatch.moveIds.length ? ` ${plural(newBatch.moveIds.length, 'document')} moved into it.` : ''}`)
            open(b.id)
          }}
          notify={notify}
        />
      )}

      {toast && <div className={`toast ${toast.kind}`} onClick={() => setToast(null)}>{toast.msg}</div>}
    </div>
  )
}

function Stat({ label, value, tone = '' }) {
  return (
    <div className={`stat ${tone}`}>
      <div className="stat-value">{value}</div>
      <div className="stat-label">{label}</div>
    </div>
  )
}

function Badge({ status }) {
  const cls = { Matched: 'ok', 'Not Matched': 'bad', Incomplete: 'warn' }[status]
  const text = { Matched: 'Matched', 'Not Matched': 'Not matched', Incomplete: 'Incomplete' }[status]
  return <span className={`badge ${cls}`}>{text}</span>
}

function Person({ name, display, at, stamp }) {
  const shown = personName(name, display)
  if (!shown) return <span className="muted">No stamp</span>
  return (
    <div>
      <div className="person">{shown}</div>
      <div className="sub">
        {display && name && display !== name ? `${name} · ` : ''}
        {stamp && stamp !== 'Reviewed' ? `${stamp} · ` : ''}
        {fmt(at)}
      </div>
    </div>
  )
}

/* ---------------- Batch: approved names ---------------- */

function BatchPanel({ batch, people, refresh, notify, afterDelete }) {
  const [editing, setEditing] = useState(false)
  const [meta, setMeta] = useState({ name: batch.name, description: batch.description || '' })
  const [form, setForm] = useState({ name: '', designation: '', role: 'preparer' })
  const [paste, setPaste] = useState(null) // null | { text, rows }
  const fileInput = useRef()

  const preparers = people.filter((p) => p.role === 'preparer')
  const reviewers = people.filter((p) => p.role === 'reviewer')

  const saveMeta = async (e) => {
    e.preventDefault()
    try {
      await api(`/batches/${batch.id}`, json('PATCH', meta))
      setEditing(false)
      await refresh()
    } catch (err) {
      notify(err.message, 'error')
    }
  }

  const removeBatch = async () => {
    const n = batch.document_count
    if (!window.confirm(`Delete batch "${batch.name}" and its approved names?` +
      (n ? `\n\nIts ${plural(n, 'document')} will stay in the tool, moved to "Unassigned".` : ''))) return
    await api(`/batches/${batch.id}`, { method: 'DELETE' })
    notify(`Batch "${batch.name}" deleted.`)
    afterDelete()
  }

  const addPeople = async (list) => {
    try {
      const res = await api(`/batches/${batch.id}/people`, json('POST', { people: list }))
      notify(`${plural(res.added, 'name')} saved to "${batch.name}".`)
      await refresh()
      return true
    } catch (err) {
      notify(err.message, 'error')
      return false
    }
  }

  const addOne = async (e) => {
    e.preventDefault()
    if (await addPeople([form])) setForm({ ...form, name: '', designation: '' })
  }

  const parsePaste = async () => {
    try {
      const rows = await api('/parse-names', json('POST', { text: paste.text }))
      if (!rows.length) return notify('No names found in that text.', 'error')
      setPaste({ ...paste, rows: rows.map((r) => ({ ...r, keep: true })) })
    } catch (err) {
      notify(err.message, 'error')
    }
  }

  const savePaste = async () => {
    if (await addPeople(paste.rows.filter((r) => r.keep && r.name.trim()))) setPaste(null)
  }

  const importFile = async (file) => {
    if (!file) return
    const fd = new FormData()
    fd.append('file', file)
    try {
      const res = await api(`/batches/${batch.id}/people/import`, { method: 'POST', body: fd })
      notify(`Imported ${plural(res.imported, 'name')}.`)
      await refresh()
    } catch (err) {
      notify(`Import failed: ${err.message}`, 'error')
    } finally {
      fileInput.current.value = ''
    }
  }

  const removePerson = async (p) => {
    await api(`/people/${p.id}`, { method: 'DELETE' })
    await refresh()
  }

  const setRow = (i, patch) => setPaste({ ...paste, rows: paste.rows.map((r, j) => (j === i ? { ...r, ...patch } : r)) })

  return (
    <div className="card batch-panel">
      <div className="panel-head">
        {editing ? (
          <form className="form-row" onSubmit={saveMeta}>
            <label>Batch name<input value={meta.name} onChange={(e) => setMeta({ ...meta, name: e.target.value })} required /></label>
            <label>Description<input value={meta.description} onChange={(e) => setMeta({ ...meta, description: e.target.value })} /></label>
            <button className="primary" type="submit">Save</button>
            <button type="button" onClick={() => setEditing(false)}>Cancel</button>
          </form>
        ) : (
          <>
            <h3>Approved names for this batch</h3>
            <div className="actions">
              <button onClick={() => setPaste({ text: '', rows: null })}>Paste text…</button>
              <button onClick={() => fileInput.current.click()}>Import Excel / CSV…</button>
              <button onClick={() => { setMeta({ name: batch.name, description: batch.description || '' }); setEditing(true) }}>Rename</button>
              <button className="danger" onClick={removeBatch}>Delete batch</button>
            </div>
          </>
        )}
        <input ref={fileInput} type="file" accept=".csv,.xlsx" hidden onChange={(e) => importFile(e.target.files[0])} />
      </div>

      <div className="roles">
        {[['Preparers (makers)', preparers], ['Reviewers (checkers)', reviewers]].map(([label, list]) => (
          <div key={label} className="role-col">
            <div className="role-label">{label}</div>
            {list.length === 0 && <div className="muted small">None yet. Documents in this batch can't match until you add some.</div>}
            {list.map((p) => (
              <div key={p.id} className="name-chip">
                <span><b>{p.name}</b>{p.designation && <span className="muted"> · {p.designation}</span>}</span>
                <button className="icon" title="Remove" aria-label={`Remove ${p.name}`} onClick={() => removePerson(p)}>✕</button>
              </div>
            ))}
          </div>
        ))}
      </div>

      <form className="form-row add-name" onSubmit={addOne}>
        <label>Name<input required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="e.g. Sangita Memane" /></label>
        <label>Designation <span className="muted">(optional)</span><input value={form.designation} onChange={(e) => setForm({ ...form, designation: e.target.value })} placeholder="e.g. Senior Accountant" /></label>
        <label className="narrow">Role
          <select value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })}>
            <option value="preparer">Preparer</option>
            <option value="reviewer">Reviewer</option>
          </select>
        </label>
        <button className="primary" type="submit">Add name</button>
      </form>

      {paste && (
        <div className="paste">
          {!paste.rows ? (
            <>
              <label className="block-label">
                Paste a note or list of names. Names written as <i>Name (Designation)</i> are picked up; the ones after the
                word “reviewed” become reviewers. A plain list with one name per line also works.
                <textarea rows={4} value={paste.text} onChange={(e) => setPaste({ ...paste, text: e.target.value })}
                  placeholder="Selected entries prepared by Omkar Bhagwat (Analyst-Finance), … reviewed by Shruti Divekar (Manager Finance) …" />
              </label>
              <div className="actions">
                <button className="primary" onClick={parsePaste} disabled={!paste.text.trim()}>Find names</button>
                <button onClick={() => setPaste(null)}>Cancel</button>
              </div>
            </>
          ) : (
            <>
              <div className="role-label">Check the names before saving</div>
              <table className="compact">
                <thead><tr><th></th><th>Name</th><th>Designation</th><th>Role</th></tr></thead>
                <tbody>
                  {paste.rows.map((r, i) => (
                    <tr key={i}>
                      <td><input type="checkbox" checked={r.keep} onChange={(e) => setRow(i, { keep: e.target.checked })} aria-label={`Include ${r.name}`} /></td>
                      <td><input value={r.name} onChange={(e) => setRow(i, { name: e.target.value })} /></td>
                      <td><input value={r.designation || ''} onChange={(e) => setRow(i, { designation: e.target.value })} /></td>
                      <td>
                        <select value={r.role} onChange={(e) => setRow(i, { role: e.target.value })}>
                          <option value="preparer">Preparer</option>
                          <option value="reviewer">Reviewer</option>
                        </select>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <div className="actions">
                <button className="primary" onClick={savePaste}>Save {plural(paste.rows.filter((r) => r.keep).length, 'name')}</button>
                <button onClick={() => setPaste({ ...paste, rows: null })}>Back</button>
                <button onClick={() => setPaste(null)}>Cancel</button>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  )
}

/* ---------------- New batch dialog ---------------- */

function NewBatchDialog({ batches, moveIds, onClose, onCreated, notify }) {
  const [form, setForm] = useState({ name: '', description: '', copy_names_from: '' })
  const submit = async (e) => {
    e.preventDefault()
    try {
      const b = await api('/batches', json('POST', { ...form, copy_names_from: form.copy_names_from ? Number(form.copy_names_from) : null }))
      if (moveIds.length) await api('/documents/move', json('POST', { ids: moveIds, batch_id: b.id }))
      onCreated(b)
    } catch (err) {
      notify(err.message, 'error')
    }
  }
  return (
    <div className="overlay" onClick={onClose}>
      <form className="dialog" onClick={(e) => e.stopPropagation()} onSubmit={submit}>
        <h3>New batch</h3>
        {moveIds.length > 0 && <p className="muted">{plural(moveIds.length, 'selected document')} will be moved into this batch.</p>}
        <label>Batch name<input autoFocus required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="e.g. Q3 FY26 sample" /></label>
        <label>Description <span className="muted">(optional)</span><input value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} /></label>
        {batches.length > 0 && (
          <label>Start with names from
            <select value={form.copy_names_from} onChange={(e) => setForm({ ...form, copy_names_from: e.target.value })}>
              <option value="">No names (add them after)</option>
              {batches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
          </label>
        )}
        <div className="actions end">
          <button type="button" onClick={onClose}>Cancel</button>
          <button className="primary" type="submit">Create batch</button>
        </div>
      </form>
    </div>
  )
}

/* ---------------- Documents ---------------- */

function Documents({ view, docs, batches, refresh, notify, onNewBatch }) {
  const [busy, setBusy] = useState(false)
  const [drag, setDrag] = useState(false)
  const [filter, setFilter] = useState('All')
  const [q, setQ] = useState('')
  const [selected, setSelected] = useState(new Set())
  const [target, setTarget] = useState(typeof view === 'number' ? String(view) : batches[0] ? String(batches[0].id) : '')
  const input = useRef()

  useEffect(() => {
    if (!target && batches[0]) setTarget(String(batches[0].id))
  }, [batches])

  const upload = async (fileList) => {
    const files = [...fileList].filter((f) => /\.pdf$/i.test(f.name))
    if (!files.length) return notify('Choose one or more PDF files.', 'error')
    setBusy(true)
    try {
      const res = []
      for (const [i, f] of files.entries()) {
        setBusy(`Reading ${i + 1} of ${files.length}: ${f.name}`)
        const form = new FormData()
        form.append('files', f)
        if (target) form.append('batch_id', target)
        try {
          res.push(...(await api('/documents', { method: 'POST', body: form })))
        } catch (e) {
          res.push({ file_name: f.name, error: e.message })
        }
      }
      const ok = res.filter((r) => !r.error).length
      const errs = res.filter((r) => r.error)
      notify(
        `${plural(ok, 'document')} added.` +
          (errs.length ? ` Skipped: ${errs.map((e) => `${e.file_name} (${e.error})`).join('; ')}` : ''),
        errs.length ? 'error' : 'info',
      )
      await refresh()
    } catch (e) {
      notify(`Upload failed: ${e.message}`, 'error')
    } finally {
      setBusy(false)
      if (input.current) input.current.value = ''
    }
  }

  const shown = docs.filter(
    (d) =>
      (filter === 'All' || d.status === filter) &&
      (!q ||
        [d.file_name, d.jv_reference, d.batch_name, d.preparer_name, d.preparer_display, d.reviewer_name, d.reviewer_display]
          .join(' ').toLowerCase().includes(q.toLowerCase())),
  )
  const selectedIds = [...selected].filter((id) => docs.some((d) => d.id === id))

  const toggle = (id) => {
    const s = new Set(selected)
    s.has(id) ? s.delete(id) : s.add(id)
    setSelected(s)
  }
  const allShownSelected = shown.length > 0 && shown.every((d) => selected.has(d.id))
  const toggleAll = () => setSelected(allShownSelected ? new Set() : new Set(shown.map((d) => d.id)))

  const move = async (ids, value) => {
    if (value === '__new') return onNewBatch(ids)
    const batchId = value === '' ? null : Number(value)
    try {
      await api('/documents/move', json('POST', { ids, batch_id: batchId }))
      const name = batchId ? batches.find((b) => b.id === batchId)?.name : 'Unassigned'
      notify(`${plural(ids.length, 'document')} moved to "${name}".`)
      setSelected(new Set())
      await refresh()
    } catch (e) {
      notify(`Move failed: ${e.message}`, 'error')
    }
  }

  const remove = async (ids) => {
    const label = ids.length === 1 ? `"${docs.find((d) => d.id === ids[0])?.file_name}"` : plural(ids.length, 'document')
    if (!window.confirm(`Delete ${label} from the list? This can't be undone.`)) return
    try {
      await api('/documents/delete', json('POST', { ids }))
      setSelected(new Set())
      notify(`Deleted ${label}.`)
      await refresh()
    } catch (e) {
      notify(`Delete failed: ${e.message}`, 'error')
    }
  }

  const exportCsv = () => {
    const head = ['File name', 'JV reference', 'Batch', 'Uploaded', 'Preparer', 'Prepared at', 'Reviewer', 'Reviewed at', 'Status', 'Remarks']
    const rows = shown.map((d) => [
      d.file_name, d.jv_reference || '', d.batch_name || 'Unassigned', fmt(d.uploaded_at),
      personName(d.preparer_name, d.preparer_display) || '', fmt(d.prepared_at),
      personName(d.reviewer_name, d.reviewer_display) || '', fmt(d.reviewed_at),
      d.status, [...d.issues, ...d.warnings].join(' | '),
    ])
    const csv = [head, ...rows].map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\n')
    const a = document.createElement('a')
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }))
    a.download = `jv-maker-checker-${new Date().toISOString().slice(0, 10)}.csv`
    a.click()
  }

  const BatchOptions = () => (
    <>
      {batches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
      <option value="">Unassigned</option>
      <option value="__new">+ New batch…</option>
    </>
  )

  return (
    <section>
      <div
        className={`drop ${drag ? 'over' : ''} ${busy ? 'busy' : ''}`}
        onDragOver={(e) => { e.preventDefault(); setDrag(true) }}
        onDragLeave={() => setDrag(false)}
        onDrop={(e) => { e.preventDefault(); setDrag(false); upload(e.dataTransfer.files) }}
      >
        <input ref={input} type="file" accept="application/pdf" multiple hidden onChange={(e) => upload(e.target.files)} />
        <strong>{busy ? (typeof busy === 'string' ? busy : 'Reading documents…') : 'Drop JV PDFs here'}</strong>
        <div className="drop-row">
          <button className="primary" disabled={busy} onClick={() => input.current.click()}>Choose files…</button>
          <label className="inline">
            Add to batch
            <select value={target} onChange={(e) => setTarget(e.target.value)}>
              {batches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
              <option value="">Unassigned</option>
            </select>
          </label>
        </div>
      </div>

      <div className="toolbar">
        <div className="filters">
          {['All', 'Matched', 'Not Matched', 'Incomplete'].map((f) => (
            <button key={f} className={`chip ${filter === f ? 'active' : ''}`} onClick={() => setFilter(f)}>
              {f === 'Not Matched' ? 'Not matched' : f}
            </button>
          ))}
          <input className="search" placeholder="Search file, JV no., batch or name" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <div className="actions">
          {selectedIds.length > 0 && (
            <>
              <select value="placeholder" onChange={(e) => move(selectedIds, e.target.value)} aria-label="Move selected documents to batch">
                <option value="placeholder" disabled>Move {selectedIds.length} to batch…</option>
                <BatchOptions />
              </select>
              <button className="danger" onClick={() => remove(selectedIds)}>Delete selected ({selectedIds.length})</button>
            </>
          )}
          <button onClick={exportCsv} disabled={!shown.length}>Export CSV</button>
        </div>
      </div>

      {shown.length === 0 ? (
        <div className="empty">{docs.length ? 'No documents match this filter.' : 'No documents here yet.'}</div>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th><input type="checkbox" checked={allShownSelected} onChange={toggleAll} aria-label="Select all" /></th>
                <th>Document</th>
                <th>Batch</th>
                <th>Prepared by</th>
                <th>Reviewed by</th>
                <th>Result</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {shown.map((d) => (
                <tr key={d.id} className={`row-${d.status.replace(' ', '-').toLowerCase()}`}>
                  <td><input type="checkbox" checked={selected.has(d.id)} onChange={() => toggle(d.id)} aria-label={`Select ${d.file_name}`} /></td>
                  <td>
                    <div className="file">{d.file_name}</div>
                    <div className="sub">
                      {d.jv_reference ? `Ref ${d.jv_reference} · ` : ''}{plural(d.page_count, 'page')} · uploaded {fmt(d.uploaded_at)}
                    </div>
                  </td>
                  <td>
                    <select className="batch-select" value={d.batch_id ?? ''} onChange={(e) => move([d.id], e.target.value)} aria-label={`Batch for ${d.file_name}`}>
                      <BatchOptions />
                    </select>
                  </td>
                  <td><Person name={d.preparer_name} display={d.preparer_display} at={d.prepared_at} /></td>
                  <td><Person name={d.reviewer_name} display={d.reviewer_display} at={d.reviewed_at} stamp={d.reviewer_stamp} /></td>
                  <td>
                    <Badge status={d.status} />
                    {d.issues.map((m, i) => <div key={i} className="issue">{m}</div>)}
                    {d.warnings.map((m, i) => <div key={i} className="warning">⚠ {m}</div>)}
                  </td>
                  <td><button className="icon" title="Delete" aria-label={`Delete ${d.file_name}`} onClick={() => remove([d.id])}>✕</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}
