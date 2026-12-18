/* Agent Build Runner — 任务 API（Cloudflare Worker + D1 + R2，按用户隔离，产物临时链接交付） */
const json = (data, status = 200, extra = {}) => Response.json(data, { status, headers: { "Cache-Control": "no-store", ...extra } });
const err = (status, error, message) => json({ ok: false, error, message }, status);
const rid = (p) => p + "_" + [...crypto.getRandomValues(new Uint8Array(12))].map((b) => b.toString(16).padStart(2, "0")).join("");

function envOf(env) {
  return {
    authMe: env.AVATAR_AUTH_ME || "https://lilyco-d3gxcay0md44930a2-1542625266.ap-shanghai.app.tcloudbase.com/avatar-ai/auth/me",
    ghToken: env.GITHUB_TOKEN || "",
    ghRepo: env.GITHUB_REPO || "",
    callbackSecret: env.TASK_CALLBACK_SECRET || "",
    ttlSec: Number(env.ARTIFACT_TTL_SECONDS || 24 * 3600),
    maxArtifact: Number(env.MAX_ARTIFACT_BYTES || 80 * 1024 * 1024),
  };
}

async function authUser(req, env) {
  const a = req.headers.get("Authorization") || "";
  const token = a.replace(/^Bearer\s+/i, "").trim();
  if (!/^[a-f0-9]{64}$/.test(token)) return null;
  try {
    const r = await fetch(envOf(env).authMe, { headers: { Authorization: "Bearer " + token } });
    if (!r.ok) return null;
    const d = await r.json();
    return d && d.ok && d.user && typeof d.user.id === "string" ? d.user : null;
  } catch (_) { return null; }
}

async function dispatch(env, payload) {
  const c = envOf(env);
  if (!c.ghToken || !c.ghRepo) return { ok: false, skipped: "not-configured" };
  const r = await fetch(`https://api.github.com/repos/${c.ghRepo}/dispatches`, {
    method: "POST",
    headers: { Authorization: "Bearer " + c.ghToken, Accept: "application/vnd.github+json", "Content-Type": "application/json", "User-Agent": "agent-build-runner" },
    body: JSON.stringify({ event_type: "build-task", client_payload: payload }),
  });
  return { ok: r.ok, status: r.status };
}

async function route(req, env, ctx) {
  const url = new URL(req.url);
  const p = url.pathname;
  if (req.method === "GET" && p === "/health") return json({ ok: true, service: "agent-build-runner", delivery: "r2-temp-link", isolation: "user-namespace" });

  if (req.method === "POST" && p === "/api/tasks") {
    const user = await authUser(req, env);
    if (!user) return err(401, "UNAUTHORIZED", "请先登录 lain42.top/avatar 账户");
    const body = await req.json().catch(() => ({}));
    const prompt = String(body.prompt || "").trim().slice(0, 1000);
    const template = ["android", "web"].includes(body.template) ? body.template : "android";
    if (!prompt) return err(400, "EMPTY_PROMPT", "请描述要实现的需求");
    const id = rid("t");
    const now = Date.now();
    const ns = `u-${user.id.slice(0, 16)}/${id}`;
    await env.DB.prepare("INSERT INTO tasks(id,user_id,username,namespace,template,prompt,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)")
      .bind(id, user.id, user.username || "", ns, template, prompt, "queued", now, now).run();
    const d = await dispatch(env, { taskId: id, userId: user.id, namespace: ns, template, prompt });
    const status = d.ok ? "queued" : "dispatch_failed";
    if (!d.ok) await env.DB.prepare("UPDATE tasks SET status=?, error=?, updated_at=? WHERE id=?").bind(status, "dispatch: " + (d.skipped || d.status), Date.now(), id).run();
    const row = await env.DB.prepare("SELECT id,user_id,namespace,template,prompt,status,created_at,updated_at FROM tasks WHERE id=?").bind(id).first();
    return json({ ok: d.ok, task: row, dispatch: d }, d.ok ? 201 : 502);
  }

  if (req.method === "GET" && p.startsWith("/api/tasks/")) {
    const user = await authUser(req, env);
    if (!user) return err(401, "UNAUTHORIZED", "请先登录");
    const id = p.slice("/api/tasks/".length);
    const row = await env.DB.prepare("SELECT id,user_id,namespace,template,prompt,status,created_at,updated_at,expires_at,link FROM tasks WHERE id=? AND user_id=?").bind(id, user.id).first();
    if (!row) return err(404, "NOT_FOUND", "任务不存在");
    return json({ ok: true, task: row });
  }

  if (req.method === "POST" && p.startsWith("/api/tasks/") && p.endsWith("/status")) {
    const c = envOf(env);
    if (!c.callbackSecret || req.headers.get("X-Task-Secret") !== c.callbackSecret) return err(403, "FORBIDDEN", "回调密钥无效");
    const id = p.slice("/api/tasks/".length, -"/status".length);
    const body = await req.json().catch(() => ({}));
    const st = ["running", "failed", "queued"].includes(body.status) ? body.status : "running";
    await env.DB.prepare("UPDATE tasks SET status=?, error=?, updated_at=? WHERE id=?").bind(st, body.error ? String(body.error).slice(0, 200) : null, Date.now(), id).run();
    return json({ ok: true, id, status: st });
  }

  if (req.method === "POST" && p.startsWith("/api/tasks/") && p.endsWith("/artifact")) {
    const c = envOf(env);
    if (!c.callbackSecret || req.headers.get("X-Task-Secret") !== c.callbackSecret) return err(403, "FORBIDDEN", "回调密钥无效");
    const id = p.slice("/api/tasks/".length, -"/artifact".length);
    const task = await env.DB.prepare("SELECT * FROM tasks WHERE id=?").bind(id).first();
    if (!task) return err(404, "NOT_FOUND", "任务不存在");
    const cl = Number(req.headers.get("Content-Length") || 0);
    if (cl > c.maxArtifact) return err(413, "TOO_LARGE", "产物超过大小限制");
    const name = String(req.headers.get("X-Artifact-Name") || "artifact.bin").replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 80);
    const key = `${task.namespace}/${name}`;
    let link = String(req.headers.get("X-External-Link") || "");
    const ct = req.headers.get("Content-Type") || "application/octet-stream";
    if (!link) {
      const buf = await req.arrayBuffer();
      if (buf.byteLength > c.maxArtifact) return err(413, "TOO_LARGE", "产物超过大小限制");
      const existing = await env.DB.prepare("SELECT artifact_key FROM tasks WHERE id=?").bind(id).first();
      if (existing && existing.artifact_key) { try { await env.ARTIFACTS.delete(existing.artifact_key); } catch (_) {} }
      await env.ARTIFACTS.put(key, buf, { httpMetadata: { contentType: ct } });
      const token = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");
      link = `${url.origin}/artifact/${id}/${token}?name=${encodeURIComponent(name)}`;
      await env.DB.prepare("UPDATE tasks SET artifact_key=?, artifact_token=?, link=?, status='succeeded', updated_at=?, expires_at=? WHERE id=?")
        .bind(key, token, link, Date.now(), Date.now() + c.ttlSec * 1000, id).run();
    } else {
      await env.DB.prepare("UPDATE tasks SET link=?, status='succeeded', updated_at=?, expires_at=? WHERE id=?")
        .bind(link, Date.now(), Date.now() + c.ttlSec * 1000, id).run();
    }
    return json({ ok: true, id, link });
  }

  if (req.method === "GET" && p.startsWith("/artifact/")) {
    const [, , id, token] = p.split("/");
    const row = await env.DB.prepare("SELECT artifact_key,artifact_token,expires_at,status FROM tasks WHERE id=?").bind(id).first();
    if (!row || !row.artifact_key || row.artifact_token !== token || (row.expires_at && row.expires_at < Date.now())) return err(404, "EXPIRED", "链接不存在或已过期");
    const obj = await env.ARTIFACTS.get(row.artifact_key);
    if (!obj) return err(404, "GONE", "产物已清理");
    const name = url.searchParams.get("name") || "artifact.bin";
    return new Response(obj.body, { headers: { "Content-Type": obj.httpMetadata?.contentType || "application/octet-stream", "Content-Disposition": `attachment; filename="${name.replace(/["\r\n]/g, "")}"`, "Cache-Control": "private, no-store" } });
  }
  return err(404, "NOT_FOUND", "未知接口");
}

export default {
  async fetch(req, env, ctx) { try { return await route(req, env, ctx); } catch (e) { return err(500, "SERVER_ERROR", String((e && e.message) || e).slice(0, 200)); } },
  async scheduled(_event, env, ctx) {
    const cutoff = Date.now();
    const rows = await env.DB.prepare("SELECT id,artifact_key FROM tasks WHERE expires_at IS NOT NULL AND expires_at < ?").bind(cutoff).all();
    for (const r of rows.results || []) {
      if (r.artifact_key) { try { await env.ARTIFACTS.delete(r.artifact_key); } catch (_) {} }
      await env.DB.prepare("DELETE FROM tasks WHERE id=?").bind(r.id).run();
    }
  },
};
