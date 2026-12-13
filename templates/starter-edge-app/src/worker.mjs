// Portable Web-Standard Edge Worker targeting Edge Forms 1.0.0
// (ModuleWorker/1.0.0 + SQLiteDatabase/1.0.0).

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function renderHome(title) {
  const safeTitle = escapeHtml(title);
  return new Response(
    `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${safeTitle}</title>
  <style>
    body { font-family: system-ui, sans-serif; max-width: 40rem; margin: 3rem auto; padding: 0 1rem; color: #111; }
    form { display: flex; gap: 0.5rem; margin: 1.5rem 0; }
    input { flex: 1; padding: 0.5rem 0.75rem; font-size: 1rem; }
    button { padding: 0.5rem 1rem; font-size: 1rem; cursor: pointer; }
    ul { list-style: none; padding: 0; }
    li { padding: 0.5rem 0; border-bottom: 1px solid #e5e7eb; display: flex; justify-content: space-between; }
    time { color: #6b7280; font-size: 0.875rem; }
  </style>
</head>
<body>
  <h1>${safeTitle}</h1>
  <form id="f">
    <input id="title" name="title" placeholder="Add an item..." maxlength="200" required>
    <button type="submit">Add</button>
  </form>
  <ul id="list"></ul>
  <script>
    const list = document.getElementById("list");
    const form = document.getElementById("f");
    const input = document.getElementById("title");
    async function load() {
      const res = await fetch("/api/items");
      const { items } = await res.json();
      list.replaceChildren(...items.map((item) => {
        const li = document.createElement("li");
        const span = document.createElement("span");
        span.textContent = item.title;
        const time = document.createElement("time");
        time.textContent = new Date(item.created_at).toLocaleString();
        li.append(span, time);
        return li;
      }));
    }
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const title = input.value.trim();
      if (!title) return;
      await fetch("/api/items", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title }),
      });
      input.value = "";
      await load();
    });
    load();
  </script>
</body>
</html>`,
    { headers: { "content-type": "text/html; charset=utf-8" } },
  );
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === "GET" && url.pathname === "/healthz") {
      return json({ ok: true });
    }

    if (request.method === "GET" && url.pathname === "/") {
      return renderHome(env.APP_TITLE || "Starter Edge App");
    }

    if (request.method === "GET" && url.pathname === "/api/items") {
      const { rows } = await env.DB.query(
        "SELECT id, title, created_at FROM items ORDER BY id DESC LIMIT ?1",
        [50],
      );
      return json({ items: rows });
    }

    if (request.method === "POST" && url.pathname === "/api/items") {
      let body;
      try {
        body = await request.json();
      } catch {
        return json({ error: "invalid_json" }, 400);
      }
      const title = typeof body?.title === "string" ? body.title.trim() : "";
      if (!title || title.length > 200) {
        return json({ error: "title must be 1..200 characters" }, 400);
      }
      const now = new Date().toISOString();
      const { rows } = await env.DB.execute(
        "INSERT INTO items (title, created_at) VALUES (?1, ?2) RETURNING id, title, created_at",
        [title, now],
      );
      return json({ item: rows[0] }, 201);
    }

    return json({ error: "not_found" }, 404);
  },
};
