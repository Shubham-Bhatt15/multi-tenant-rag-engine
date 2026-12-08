import { useCallback, useEffect, useState } from "react";

async function api(path, { token, method = "GET", json, form } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (json) headers["Content-Type"] = "application/json";
  if (form) headers["Idempotency-Key"] = crypto.randomUUID();
  const res = await fetch(`/api${path}`, {
    method,
    headers,
    body: json ? JSON.stringify(json) : form,
  });
  const body = await res.json().catch(() => ({}));
  return { status: res.status, body };
}

const rowsOf = (b) => (Array.isArray(b) ? b : b.items ?? b.documents ?? []);
const css = {
  page: { fontFamily: "system-ui, sans-serif", maxWidth: 820, margin: "24px auto", padding: "0 16px" },
  card: { border: "1px solid #ccc", borderRadius: 8, padding: 16, marginBottom: 16 },
  row: { display: "flex", gap: 8, alignItems: "center", marginBottom: 8, flexWrap: "wrap" },
  err: { color: "#b00020" },
  muted: { color: "#666", fontSize: 13 },
};
const statusColor = { ready: "#1b7f3b", failed: "#b00020", processing: "#a65e00", pending: "#555" };

function Auth({ onToken }) {
  const [orgName, setOrgName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [msg, setMsg] = useState("");

  async function login() {
    const r = await api("/auth/login", { method: "POST", json: { email, password } });
    if (r.body.token) onToken(r.body.token);
    else setMsg(`Login failed (${r.status}): ${r.body.message ?? "unknown error"}`);
  }
  async function register() {
    const r = await api("/auth/register-org", { method: "POST", json: { orgName, email, password } });
    if (r.body.token) onToken(r.body.token);
    else setMsg(`Register failed (${r.status}): ${r.body.message ?? JSON.stringify(r.body)}`);
  }

  return (
    <div style={css.card}>
      <h3>Sign in</h3>
      <div style={css.row}>
        <input placeholder="email" value={email} onChange={(e) => setEmail(e.target.value)} />
        <input placeholder="password" type="password" value={password} onChange={(e) => setPassword(e.target.value)} />
        <button onClick={login}>Log in</button>
      </div>
      <div style={css.row}>
        <input placeholder="new org name" value={orgName} onChange={(e) => setOrgName(e.target.value)} />
        <button onClick={register}>Register org (becomes admin)</button>
      </div>
      {msg && <div style={css.err}>{msg}</div>}
    </div>
  );
}

function Documents({ token }) {
  const [docs, setDocs] = useState([]);
  const [file, setFile] = useState(null);
  const [title, setTitle] = useState("");
  const [msg, setMsg] = useState("");

  const refresh = useCallback(async () => {
    const r = await api("/documents?limit=20", { token });
    if (r.status === 200) setDocs(rowsOf(r.body));
  }, [token]);

  // poll every 2 s, one request: cheap enough not to disturb the worker
  useEffect(() => {
    refresh();
    const t = setInterval(refresh, 2000);
    return () => clearInterval(t);
  }, [refresh]);

  async function upload() {
    if (!file) return setMsg("Choose a .txt or .md file first.");
    const form = new FormData();
    form.append("file", file);
    form.append("title", title || file.name);
    const r = await api("/documents", { token, method: "POST", form });
    setMsg(r.status < 300 ? `Uploaded (${r.body.id}). Processing...` : `Upload failed (${r.status}): ${r.body.message ?? ""}`);
    refresh();
  }

  return (
    <div style={css.card}>
      <h3>Documents</h3>
      <div style={css.row}>
        <input type="file" accept=".txt,.md,text/plain,text/markdown" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        <input placeholder="title (optional)" value={title} onChange={(e) => setTitle(e.target.value)} />
        <button onClick={upload}>Upload</button>
      </div>
      {msg && <div style={css.muted}>{msg}</div>}
      <table style={{ width: "100%", marginTop: 8 }}>
        <thead><tr><th align="left">Title</th><th align="left">Status</th><th align="left">Id</th></tr></thead>
        <tbody>
          {docs.map((d) => (
            <tr key={d.id}>
              <td>{d.title ?? d.filename}</td>
              <td style={{ color: statusColor[d.status] ?? "#000", fontWeight: 600 }}>{d.status}</td>
              <td style={css.muted}>{String(d.id).slice(0, 8)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Dlq({ token }) {
  const [items, setItems] = useState([]);
  const [msg, setMsg] = useState("");

  const load = useCallback(async () => {
    const r = await api("/admin/ingestion-dlq?limit=20", { token });
    if (r.status === 200) { setItems(r.body.items ?? []); setMsg(""); }
    else if (r.status === 403) setMsg("Admin only: your role cannot see the dead-letter queue.");
    else setMsg(`Could not load DLQ (${r.status}).`);
  }, [token]);

  useEffect(() => { load(); }, [load]);

  async function retry(id) {
    const r = await api(`/admin/ingestion-dlq/${id}/retry`, { token, method: "POST" });
    setMsg(r.status === 202 ? "Retry queued." : `Retry refused (${r.status}): ${r.body.error ?? ""}`);
    load();
  }

  return (
    <div style={css.card}>
      <h3>Failed ingestions (admin)</h3>
      <button onClick={load}>Refresh</button>
      {msg && <div style={css.muted}>{msg}</div>}
      <table style={{ width: "100%", marginTop: 8 }}>
        <thead><tr><th align="left">Document</th><th align="left">Error</th><th align="left">Tries</th><th /></tr></thead>
        <tbody>
          {items.map((i) => (
            <tr key={i.id}>
              <td style={css.muted}>{String(i.document_id).slice(0, 8)}</td>
              <td>{String(i.error).slice(0, 80)}</td>
              <td>{i.attempts}</td>
              <td>
                {i.retried_at ? <span style={css.muted}>retried</span> : <button onClick={() => retry(i.id)}>Retry</button>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {items.length === 0 && !msg && <div style={css.muted}>No failures.</div>}
    </div>
  );
}

export default function App() {
  const [token, setToken] = useState(null); // kept in memory only
  return (
    <div style={css.page}>
      <h2>Knowledge Engine</h2>
      {!token ? (
        <Auth onToken={setToken} />
      ) : (
        <>
          <div style={css.row}><button onClick={() => setToken(null)}>Log out</button></div>
          <Documents token={token} />
          <Dlq token={token} />
        </>
      )}
    </div>
  );
}