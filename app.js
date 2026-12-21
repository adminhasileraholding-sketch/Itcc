const owner = "itcc-eraamazing";
const api = "https://api.github.com";

const state = {
  view: "overview",
  repositories: [],
  issues: [],
  pulls: [],
};

const elements = {
  title: document.querySelector("#page-title"),
  sectionTitle: document.querySelector("#section-title"),
  content: document.querySelector("#content"),
  loading: document.querySelector("#loading"),
  repoCount: document.querySelector("#repo-count"),
  issueCount: document.querySelector("#issue-count"),
  pullCount: document.querySelector("#pull-count"),
};

async function fetchJson(url) {
  const response = await fetch(url, {
    headers: { Accept: "application/vnd.github+json" },
  });

  if (!response.ok) {
    throw new Error(`GitHub API: ${response.status} ${response.statusText}`);
  }

  return response.json();
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function formatDate(value) {
  return new Intl.DateTimeFormat("id-ID", {
    day: "numeric",
    month: "short",
    year: "numeric",
  }).format(new Date(value));
}

function renderRepositories(items) {
  return items.map((repo) => `
    <a class="item-card" href="${repo.html_url}" target="_blank" rel="noreferrer">
      <h3>${escapeHtml(repo.name)}</h3>
      <p>${escapeHtml(repo.description || "Tidak ada deskripsi.")}</p>
      <div class="meta">
        <span class="badge">${escapeHtml(repo.visibility || "public")}</span>
        <span>★ ${repo.stargazers_count}</span>
      </div>
    </a>
  `).join("");
}

function renderIssues(items) {
  return items.map((issue) => `
    <a class="item-card" href="${issue.html_url}" target="_blank" rel="noreferrer">
      <h3>#${issue.number} ${escapeHtml(issue.title)}</h3>
      <p>${escapeHtml(issue.repository_url.split("/").pop())}</p>
      <div class="meta">
        <span class="badge open">Open</span>
        <span>${formatDate(issue.created_at)}</span>
      </div>
    </a>
  `).join("");
}

function renderPulls(items) {
  return items.map((pull) => `
    <a class="item-card" href="${pull.html_url}" target="_blank" rel="noreferrer">
      <h3>#${pull.number} ${escapeHtml(pull.title)}</h3>
      <p>${escapeHtml(pull.repository_url.split("/").pop())}</p>
      <div class="meta">
        <span class="badge open">Open</span>
        <span>${formatDate(pull.created_at)}</span>
      </div>
    </a>
  `).join("");
}

function render() {
  const labels = {
    overview: ["Overview", "Aktivitas terbaru"],
    repositories: ["Repositories", "Repository organisasi"],
    issues: ["Issues", "Open issues"],
    pulls: ["Pull Requests", "Open pull requests"],
  };
  const [title, sectionTitle] = labels[state.view];
  elements.title.textContent = title;
  elements.sectionTitle.textContent = sectionTitle;

  if (state.view === "repositories") {
    elements.content.innerHTML = renderRepositories(state.repositories);
  } else if (state.view === "issues") {
    elements.content.innerHTML = renderIssues(state.issues);
  } else if (state.view === "pulls") {
    elements.content.innerHTML = renderPulls(state.pulls);
  } else {
    elements.content.innerHTML =
      renderRepositories(state.repositories.slice(0, 6)) +
      renderIssues(state.issues.slice(0, 3)) +
      renderPulls(state.pulls.slice(0, 3));
  }
}

async function loadDashboard() {
  elements.loading.hidden = false;
  elements.content.hidden = true;
  elements.loading.className = "loading";
  elements.loading.textContent = "Memuat data GitHub...";

  try {
    const [repositories, issues, pulls] = await Promise.all([
      fetchJson(`${api}/users/${owner}/repos?sort=updated&per_page=100`),
      fetchJson(`${api}/search/issues?q=is:issue+state:open+user:${owner}&per_page=100`),
      fetchJson(`${api}/search/issues?q=is:pr+state:open+user:${owner}&per_page=100`),
    ]);

    state.repositories = repositories;
    state.issues = issues.items || [];
    state.pulls = pulls.items || [];

    elements.repoCount.textContent = repositories.length;
    elements.issueCount.textContent = state.issues.length;
    elements.pullCount.textContent = state.pulls.length;

    elements.loading.hidden = true;
    elements.content.hidden = false;
    render();
  } catch (error) {
    elements.loading.hidden = false;
    elements.loading.className = "error";
    elements.loading.textContent = error.message;
  }
}

document.querySelectorAll(".nav-item").forEach((button) => {
  button.addEventListener("click", () => {
    document.querySelectorAll(".nav-item").forEach((item) => item.classList.remove("active"));
    button.classList.add("active");
    state.view = button.dataset.view;
    render();
  });
});

document.querySelector("#refresh-button").addEventListener("click", loadDashboard);

loadDashboard();
