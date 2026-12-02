const FAVORITES_KEY = "duanxian-favorites";
const PAGE_SIZE = 12;

const state = {
  data: null,
  filtered: [],
  visible: PAGE_SIZE,
  favorites: new Set(readFavorites()),
  boardSearch: "",
  reviewExpanded: false,
  morningReports: [],
  reviewReports: [],
};

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

function readFavorites() {
  try {
    const values = JSON.parse(localStorage.getItem(FAVORITES_KEY) || "[]");
    return Array.isArray(values) ? values : [];
  } catch {
    return [];
  }
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function dateValue(value) {
  return String(value || "").replaceAll("-", "");
}

function formatDate(value, includeYear = false) {
  const raw = dateValue(value);
  if (raw.length !== 8) return "--";
  const year = raw.slice(0, 4);
  const month = raw.slice(4, 6);
  const day = raw.slice(6, 8);
  return includeYear ? `${year}.${month}.${day}` : `${month}/${day}`;
}

function formatNumber(value, digits = 0) {
  const number = Number(value);
  if (!Number.isFinite(number)) return "--";
  return new Intl.NumberFormat("zh-CN", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(number);
}

function formatPercent(value, digits = 1, signed = false) {
  const number = Number(value);
  if (!Number.isFinite(number)) return "--";
  const prefix = signed && number > 0 ? "+" : "";
  return `${prefix}${number.toFixed(digits)}%`;
}

function formatAmount(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return "--";
  if (Math.abs(number) >= 100000000) return `${(number / 100000000).toFixed(1)}亿`;
  if (Math.abs(number) >= 10000) return `${(number / 10000).toFixed(0)}万`;
  return formatNumber(number, 0);
}

function formatSealTime(value) {
  const raw = String(value || "");
  if (raw.length < 4) return "--";
  return `${raw.slice(0, 2)}:${raw.slice(2, 4)}`;
}

function statusInfo(result) {
  if (result === "hit") return { className: "hit", label: "命中" };
  if (result === "miss") return { className: "miss", label: "未命中" };
  return { className: "pending", label: "待验证" };
}

function scoreBand(score) {
  const value = Number(score);
  if (value >= 75) return "核心观察";
  if (value >= 60) return "重点候选";
  if (value >= 45) return "普通观察";
  return "低分过滤";
}

function setText(selector, value) {
  const node = $(selector);
  if (node) node.textContent = value;
}

function showToast(message) {
  const toast = $("[data-toast]");
  if (!toast) return;
  toast.textContent = message;
  toast.classList.add("is-visible");
  window.clearTimeout(showToast.timer);
  showToast.timer = window.setTimeout(() => toast.classList.remove("is-visible"), 2200);
}

function hydratePage(data) {
  const { meta, summary, latest_market: market } = data;
  const sentiment = calculateSentiment(data);

  setText("[data-data-date]", formatDate(meta.data_as_of, true));
  setText("[data-hero-date]", formatDate(meta.data_as_of));
  setText("[data-sentiment-phase]", sentiment.label);
  setText("[data-hero-pushes]", formatNumber(summary.latest_pushes));
  setText("[data-hero-score]", formatNumber(summary.top_score));
  setText("[data-hero-rate]", formatPercent(summary.hit_rate));
  setText("[data-hero-rate-note]", `${summary.hits}/${summary.pushes} 次推送命中`);
  setText("[data-metric-boards]", formatNumber(summary.latest_first_boards));
  setText("[data-metric-height]", formatNumber(summary.max_boards));
  setText("[data-metric-up]", formatNumber(market.up));
  setText("[data-metric-breadth]", `占有效样本 ${breadthPercent(market)}%`);
  setText("[data-metric-pushes]", formatNumber(summary.pushes));
  setText("[data-overall-rate]", formatPercent(summary.hit_rate));
  setText("[data-generated-at]", formatGeneratedAt(meta.generated_at));
  setText("[data-current-year]", String(meta.generated_at || "").slice(0, 4) || new Date().getFullYear());

  renderBriefing(data, sentiment);
  initializeReportReplay(data);
  populateDateFilter(data.candidates);
  bindCandidateControls();
  applyCandidateFilters();
  renderPerformanceChart(data.daily_history);
  renderHistoryRows(data.daily_history);
  renderMarket(market, data.sectors);
  renderBoards(data.latest_boards);
  renderStrategy(data.strategy);
  renderTracking(data.tracking);
}

function calculateSentiment(data) {
  const count = Number(data.summary.latest_first_boards || 0);
  const maxBoards = Number(data.summary.max_boards || 0);
  const average = Number(data.latest_market?.avg_pct || 0);
  if (count >= 80 || (count >= 60 && maxBoards >= 6) || average >= 2) {
    return { label: "偏强 · 注意分化", tone: "strong" };
  }
  if (count >= 40) {
    return { label: "回暖 · 结构行情", tone: "warm" };
  }
  if (count >= 20) {
    return { label: "分歧 · 控制节奏", tone: "mixed" };
  }
  return { label: "偏弱 · 防守优先", tone: "weak" };
}

function breadthPercent(market) {
  const up = Number(market?.up || 0);
  const down = Number(market?.down || 0);
  return up + down ? ((up / (up + down)) * 100).toFixed(1) : "0.0";
}

function formatGeneratedAt(value) {
  if (!value) return "--";
  const parsed = new Date(value);
  if (Number.isNaN(parsed.valueOf())) return String(value);
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(parsed);
}

function renderBriefing(data, sentiment) {
  const { summary, latest_market: market, sectors } = data;
  const topSectors = sectors.slice(0, 2);
  const maxSector = topSectors[0];
  setText("[data-briefing-date]", formatDate(data.meta.data_as_of, true));
  setText(
    "[data-briefing-title]",
    maxSector
      ? `${sentiment.label.split(" · ")[0]}，${escapeText(maxSector.name)}方向形成合力`
      : sentiment.label,
  );
  setText(
    "[data-briefing-body]",
    `涨停池 ${summary.latest_first_boards} 家，全市场上涨 ${market.up} 家、下跌 ${market.down} 家，涨停样本 ${market.limit_up} 家。${
      topSectors.length
        ? `资金主要聚集在${topSectors.map((item) => `${item.name}（${item.count} 家）`).join("、")}，机会更偏向结构而非全面扩散。`
        : "板块方向暂未形成明显集中。"
    }`,
  );
  setText("[data-briefing-limit-up]", formatNumber(market.limit_up));
  setText("[data-briefing-down]", formatNumber(market.down));
  setText("[data-briefing-sector]", maxSector?.name || "--");
}

function escapeText(value) {
  return String(value ?? "");
}

function populateDateFilter(candidates) {
  const select = $("[data-date-filter]");
  if (!select) return;
  const dates = [...new Set(candidates.map((item) => item.screen_date))].sort().reverse();
  select.innerHTML = dates
    .map(
      (date, index) =>
        `<option value="${escapeHtml(date)}">${formatDate(date, true)}${index === 0 ? " · 最新" : ""}</option>`,
    )
    .join("");
  select.value = dates[0] || "";
}

function bindCandidateControls() {
  if (bindCandidateControls.bound) return;
  bindCandidateControls.bound = true;
  $("[data-search]")?.addEventListener("input", () => {
    state.visible = PAGE_SIZE;
    applyCandidateFilters();
  });
  $("[data-date-filter]")?.addEventListener("change", () => {
    state.visible = PAGE_SIZE;
    applyCandidateFilters();
  });
  $("[data-result-filter]")?.addEventListener("change", () => {
    state.visible = PAGE_SIZE;
    applyCandidateFilters();
  });
  $("[data-pushed-only]")?.addEventListener("change", () => {
    state.visible = PAGE_SIZE;
    applyCandidateFilters();
  });
  $("[data-sort]")?.addEventListener("change", applyCandidateFilters);
  $("[data-reset-filters]")?.addEventListener("click", resetFilters);
  $("[data-load-more]")?.addEventListener("click", () => {
    state.visible += PAGE_SIZE;
    renderCandidates();
  });
  $("[data-candidate-list]")?.addEventListener("click", handleCandidateAction);
  $("[data-candidate-list]")?.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    const detail = event.target.closest("[data-detail]");
    if (!detail) return;
    event.preventDefault();
    openStockDetail(detail.dataset.detail);
  });
}

function applyCandidateFilters() {
  if (!state.data) return;
  const date = $("[data-date-filter]")?.value || state.data.meta.data_as_of;
  const query = $("[data-search]")?.value.trim().toLowerCase() || "";
  const result = $("[data-result-filter]")?.value || "all";
  const pushedOnly = $("[data-pushed-only]")?.checked ?? true;
  const sort = $("[data-sort]")?.value || "score";

  let candidates = state.data.candidates.filter((item) => item.screen_date === date);
  if (pushedOnly) candidates = candidates.filter((item) => item.pushed === 1);
  if (result !== "all") candidates = candidates.filter((item) => item.result === result);
  if (query) {
    candidates = candidates.filter((item) =>
      [item.name, item.code, item.industry]
        .map((value) => String(value || "").toLowerCase())
        .some((value) => value.includes(query)),
    );
  }

  if (sort === "gap") {
    candidates.sort((a, b) => Number(b.next_gap || -999) - Number(a.next_gap || -999));
  } else if (sort === "result") {
    candidates.sort(
      (a, b) =>
        Number(b.next_is_lu === 1) - Number(a.next_is_lu === 1) ||
        Number(b.next_pct || -999) - Number(a.next_pct || -999),
    );
  } else {
    candidates.sort(
      (a, b) => Number(b.score || 0) - Number(a.score || 0) || Number(b.next_gap || 0) - Number(a.next_gap || 0),
    );
  }

  state.filtered = candidates;
  setText("[data-list-count]", formatNumber(candidates.length));
  const note = pushedOnly ? "当前仅显示已推送候选" : "当前显示全部候选";
  setText("[data-filter-summary]", `· ${formatDate(date, true)} · ${note}`);
  renderCandidates();
}

function renderCandidates() {
  const list = $("[data-candidate-list]");
  if (!list) return;
  const visible = state.filtered.slice(0, state.visible);
  list.innerHTML = visible.map(candidateTemplate).join("");

  const empty = $("[data-empty-state]");
  if (empty) empty.hidden = state.filtered.length > 0;

  const loadMore = $("[data-load-more]");
  if (loadMore) loadMore.hidden = state.filtered.length <= state.visible;
}

function candidateTemplate(item, index) {
  const status = statusInfo(item.result);
  const favorite = state.favorites.has(`${item.screen_date}:${item.code}`);
  const pctClass = Number(item.next_pct) > 0 ? "positive" : Number(item.next_pct) < 0 ? "negative" : "";
  const score = Math.max(0, Math.min(100, Number(item.score || 0)));
  return `
    <article class="candidate-row is-${status.className}">
      <div class="candidate-rank" aria-label="序号"><span>${String(index + 1).padStart(2, "0")}</span></div>
      <div class="candidate-main">
        <div class="candidate-name">
          <h3>${escapeHtml(item.name || "--")}</h3>
          <span class="stock-code">${escapeHtml(item.code || "--")}</span>
          <span class="status status-${status.className}">${status.label}</span>
        </div>
        <div class="candidate-sub">
          <span>${escapeHtml(item.industry || "行业未归类")}</span>
          <span>首板 ${formatDate(item.first_board_date)}</span>
          <span>${formatSealTime(item.first_seal_time)} 封板</span>
        </div>
      </div>
      <div class="candidate-metrics">
        <div class="mini-metric"><span>竞价缺口</span><strong class="${Number(item.next_gap) > 0 ? "positive" : "negative"}">${formatPercent(item.next_gap, 2, true)}</strong></div>
        <div class="mini-metric"><span>当日收盘</span><strong class="${pctClass}">${formatPercent(item.next_pct, 2, true)}</strong></div>
        <div class="mini-metric"><span>炸板次数</span><strong>${formatNumber(item.bomb_count)}</strong></div>
        <div class="mini-metric"><span>成交额</span><strong>${formatAmount(item.amount)}</strong></div>
      </div>
      <div class="candidate-metrics">
        <div class="mini-metric"><span>换手率</span><strong>${formatPercent(item.turnover, 1)}</strong></div>
        <div class="mini-metric"><span>封板资金</span><strong>${formatAmount(item.seal_money)}</strong></div>
        <div class="mini-metric"><span>首板收盘</span><strong>${formatNumber(item.lu_close, 2)}</strong></div>
        <div class="mini-metric"><span>次日开盘</span><strong>${formatNumber(item.next_open, 2)}</strong></div>
      </div>
      <div class="score-block">
        <div class="score-ring" style="--score:${score}" aria-label="规则评分 ${score}">
          <span>${formatNumber(score)}</span>
        </div>
        <div class="score-label"><span>规则评分</span><strong>${scoreBand(score)}</strong></div>
      </div>
      <div class="candidate-actions">
        <button class="favorite-button ${favorite ? "is-active" : ""}" type="button"
          data-favorite="${escapeHtml(item.screen_date)}:${escapeHtml(item.code)}"
          aria-label="${favorite ? "取消收藏" : "收藏"} ${escapeHtml(item.name)}"
          aria-pressed="${favorite}">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m12 3 2.78 5.63 6.22.9-4.5 4.39 1.06 6.2L12 17.2l-5.56 2.92 1.06-6.2L3 9.53l6.22-.9L12 3Z"></path></svg>
        </button>
        <button class="detail-button" type="button"
          data-detail="${escapeHtml(item.screen_date)}:${escapeHtml(item.code)}"
          aria-label="查看 ${escapeHtml(item.name)} 详情">详情</button>
      </div>
    </article>
  `;
}

function handleCandidateAction(event) {
  const favorite = event.target.closest("[data-favorite]");
  if (favorite) {
    event.stopPropagation();
    toggleFavorite(favorite);
    return;
  }
  const detail = event.target.closest("[data-detail]");
  if (detail) openStockDetail(detail.dataset.detail);
}

function toggleFavorite(button) {
  const key = button.dataset.favorite;
  if (state.favorites.has(key)) {
    state.favorites.delete(key);
    showToast("已取消收藏");
  } else {
    state.favorites.add(key);
    showToast("已加入本地收藏");
  }
  localStorage.setItem(FAVORITES_KEY, JSON.stringify([...state.favorites]));
  button.classList.toggle("is-active", state.favorites.has(key));
  button.setAttribute("aria-pressed", String(state.favorites.has(key)));
  button.setAttribute("aria-label", `${state.favorites.has(key) ? "取消收藏" : "收藏"} ${findCandidate(key)?.name || "候选"}`);
}

function findCandidate(key) {
  const [date, code] = String(key).split(":");
  return state.data?.candidates.find((item) => item.screen_date === date && item.code === code);
}

function openStockDetail(key) {
  const item = findCandidate(key);
  if (!item) return;
  const status = statusInfo(item.result);
  const title = $("#stock-modal-title");
  const body = $("[data-stock-modal-body]");
  if (title) title.textContent = `${item.name} · ${item.code}`;
  if (body) {
    body.innerHTML = `
      <div class="stock-detail-hero">
        <div>
          <h3>${escapeHtml(item.name || "--")}</h3>
          <p>${escapeHtml(item.industry || "未归类")} · ${formatDate(item.screen_date, true)} · 首板 ${formatDate(item.first_board_date)}</p>
        </div>
        <div class="detail-score">${formatNumber(item.score)}<span> 分</span></div>
      </div>
      <div class="detail-grid">
        <div><span>结果</span><strong>${status.label}</strong></div>
        <div><span>竞价缺口</span><strong>${formatPercent(item.next_gap, 2, true)}</strong></div>
        <div><span>当日收盘</span><strong>${formatPercent(item.next_pct, 2, true)}</strong></div>
        <div><span>封板时间</span><strong>${formatSealTime(item.first_seal_time)}</strong></div>
        <div><span>炸板次数</span><strong>${formatNumber(item.bomb_count)}</strong></div>
        <div><span>换手率</span><strong>${formatPercent(item.turnover, 2)}</strong></div>
        <div><span>成交额</span><strong>${formatAmount(item.amount)}</strong></div>
        <div><span>封板资金</span><strong>${formatAmount(item.seal_money)}</strong></div>
        <div><span>评分层级</span><strong>${scoreBand(item.score)}</strong></div>
      </div>
      <p class="detail-note">评分反映本地规则对多个维度的合成判断，不是上涨概率。结果按下一交易日收盘涨停标记，历史表现不代表未来。</p>
    `;
  }
  openModal($("#stock-modal"));
}

function resetFilters() {
  const search = $("[data-search]");
  const date = $("[data-date-filter]");
  const result = $("[data-result-filter]");
  const pushed = $("[data-pushed-only]");
  if (search) search.value = "";
  if (date) date.value = state.data.meta.data_as_of;
  if (result) result.value = "all";
  if (pushed) pushed.checked = true;
  state.visible = PAGE_SIZE;
  applyCandidateFilters();
}

function renderPerformanceChart(history) {
  const wrap = $("[data-performance-chart]");
  if (!wrap) return;
  const data = history.slice(-20);
  if (!data.length) {
    wrap.innerHTML = '<p class="loading-copy">暂无足够的已结算交易日。</p>';
    return;
  }

  const width = 1000;
  const height = 280;
  const margin = { top: 18, right: 20, bottom: 35, left: 43 };
  const innerWidth = width - margin.left - margin.right;
  const innerHeight = height - margin.top - margin.bottom;
  const maxPushes = Math.max(1, ...data.map((item) => Number(item.pushes || 0)));
  const x = (index) =>
    margin.left + (data.length === 1 ? innerWidth / 2 : (index / (data.length - 1)) * innerWidth);
  const yRate = (value) => margin.top + innerHeight - (Number(value || 0) / 100) * innerHeight;
  const barWidth = Math.max(4, Math.min(18, innerWidth / data.length - 7));

  const grid = [0, 25, 50, 75, 100]
    .map(
      (value) => `
        <line class="chart-grid-line" x1="${margin.left}" x2="${width - margin.right}" y1="${yRate(value)}" y2="${yRate(value)}"></line>
        <text class="chart-axis-label" x="${margin.left - 9}" y="${yRate(value) + 3}" text-anchor="end">${value}%</text>
      `,
    )
    .join("");

  const bars = data
    .map((item, index) => {
      const barHeight = (Number(item.pushes || 0) / maxPushes) * innerHeight * 0.38;
      return `<rect class="chart-bar" x="${x(index) - barWidth / 2}" y="${margin.top + innerHeight - barHeight}" width="${barWidth}" height="${barHeight}" rx="2">
        <title>${formatDate(item.date, true)} · 推送 ${item.pushes} 次</title>
      </rect>`;
    })
    .join("");

  const linePoints = data.map((item, index) => `${x(index)},${yRate(item.hit_rate)}`).join(" ");
  const areaPoints = `${margin.left},${margin.top + innerHeight} ${linePoints} ${x(data.length - 1)},${margin.top + innerHeight}`;
  const points = data
    .map(
      (item, index) => `
        <circle class="chart-point" cx="${x(index)}" cy="${yRate(item.hit_rate)}" r="3.2">
          <title>${formatDate(item.date, true)} · 推送 ${item.pushes}，命中 ${item.hits}，命中率 ${formatPercent(item.hit_rate)}</title>
        </circle>
      `,
    )
    .join("");
  const labels = data
    .map((item, index) => {
      const step = Math.ceil(data.length / 7);
      if (index % step !== 0 && index !== data.length - 1) return "";
      return `<text class="chart-axis-label" x="${x(index)}" y="${height - 8}" text-anchor="middle">${formatDate(item.date)}</text>`;
    })
    .join("");

  wrap.innerHTML = `
    <svg viewBox="0 0 ${width} ${height}" role="img" aria-label="最近 ${data.length} 个交易日的推送数量与命中率趋势">
      <defs>
        <linearGradient id="chart-fill" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="var(--warm)" stop-opacity="0.18"></stop>
          <stop offset="100%" stop-color="var(--warm)" stop-opacity="0"></stop>
        </linearGradient>
      </defs>
      ${grid}
      ${bars}
      <polygon class="chart-area" points="${areaPoints}"></polygon>
      <polyline class="chart-line" points="${linePoints}"></polyline>
      ${points}
      ${labels}
    </svg>
  `;
}

function renderHistoryRows(history) {
  const tbody = $("[data-history-rows]");
  if (!tbody) return;
  tbody.innerHTML = history
    .slice()
    .reverse()
    .slice(0, 80)
    .map(
      (item) => `
        <tr>
          <td class="mono">${formatDate(item.date, true)}</td>
          <td class="mono">${formatNumber(item.pushes)}</td>
          <td class="mono">${formatNumber(item.hits)}</td>
          <td>
            <div class="rate-cell">
              <span class="mono">${formatPercent(item.hit_rate)}</span>
              <span class="rate-track"><i style="width:${Math.min(100, item.hit_rate)}%"></i></span>
            </div>
          </td>
        </tr>
      `,
    )
    .join("");
}

function renderReview(review) {
  const body = $("[data-review-body]");
  if (!body) return;
  if (!review?.markdown) {
    body.innerHTML = '<p>复盘文本暂未导出，页面中的统计图仍来自本地数据库。</p>';
    return;
  }
  body.innerHTML = reportToHtml(review.markdown);
}

function renderMorning(morning) {
  const body = $("[data-morning-body]");
  if (!body) return;
  if (!morning?.markdown) {
    body.innerHTML = '<p>暂未读取到早盘竞价推送，结构化候选数据仍可正常查看。</p>';
    return;
  }
  body.innerHTML = reportToHtml(morning.markdown);
}

function initializeReportReplay(data) {
  bindReportReplay();
  const history = data.report_history || {};
  state.morningReports = Array.isArray(history.morning) && history.morning.length
    ? history.morning
    : data.latest_morning
      ? [data.latest_morning]
      : [];
  state.reviewReports = Array.isArray(history.review) && history.review.length
    ? history.review
    : data.latest_review
      ? [data.latest_review]
      : [];

  populateReportSelect("[data-morning-date-select]", state.morningReports, data.meta.data_as_of);
  populateReportSelect("[data-review-date-select]", state.reviewReports, data.meta.data_as_of);
  renderMorning(selectedReport(state.morningReports, "[data-morning-date-select]"));
  renderReview(selectedReport(state.reviewReports, "[data-review-date-select]"));
}

function populateReportSelect(selector, reports, preferredDate) {
  const select = $(selector);
  if (!select) return;
  const previous = select.value;
  select.innerHTML = reports.length
    ? reports
        .map(
          (report) =>
            `<option value="${escapeHtml(report.date)}">${formatDate(report.date, true)}</option>`,
        )
        .join("")
    : '<option value="">暂无历史记录</option>';
  const preferred = normalizeReportDate(preferredDate);
  const nextValue =
    reports.find((report) => report.date === previous)?.date ||
    reports.find((report) => report.date === preferred)?.date ||
    reports[0]?.date ||
    "";
  select.value = nextValue;
}

function normalizeReportDate(value) {
  const raw = String(value || "").replaceAll("-", "");
  if (raw.length !== 8) return "";
  return `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6, 8)}`;
}

function selectedReport(reports, selector) {
  const selectedDate = $(selector)?.value;
  return reports.find((report) => report.date === selectedDate) || reports[0] || null;
}

function bindReportReplay() {
  if (bindReportReplay.bound) return;
  bindReportReplay.bound = true;
  $("[data-morning-date-select]")?.addEventListener("change", () => {
    renderMorning(selectedReport(state.morningReports, "[data-morning-date-select]"));
  });
  $("[data-review-date-select]")?.addEventListener("change", () => {
    renderReview(selectedReport(state.reviewReports, "[data-review-date-select]"));
  });
}

function reportToHtml(markdown) {
  const lines = String(markdown || "").split(/\r?\n/);
  const output = [];
  const code = [];
  let inCode = false;

  const flushCode = () => {
    if (!code.length) return;
    output.push(`<div class="report-code">${escapeHtml(code.join("\n"))}</div>`);
    code.length = 0;
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (/^```/.test(line)) {
      if (inCode) flushCode();
      inCode = !inCode;
      continue;
    }
    if (inCode) {
      code.push(rawLine);
      continue;
    }
    if (!line || /^-{3,}$/.test(line)) continue;

    const text = formatReportInline(line);
    if (/^\*\*.+\*\*$/.test(line)) {
      const isTitle = /寻龙诀|竞价寻龙/.test(line);
      output.push(`<p class="${isTitle ? "report-title" : "report-heading"}">${text}</p>`);
    } else if (/^#{1,6}\s/.test(line)) {
      output.push(`<p class="report-heading">${formatReportInline(line.replace(/^#{1,6}\s*/, ""))}</p>`);
    } else if (/^>\s?/.test(line)) {
      output.push(`<p class="report-quote">${formatReportInline(line.replace(/^>\s?/, ""))}</p>`);
    } else if (/^[-•▸]\s?/.test(line)) {
      output.push(`<p>• ${formatReportInline(line.replace(/^[-•▸]\s?/, ""))}</p>`);
    } else {
      output.push(`<p>${text}</p>`);
    }
  }
  if (inCode) flushCode();
  return output.join("");
}

function formatReportInline(value) {
  return escapeHtml(value).replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
}

function renderMarket(market, sectors) {
  setText("[data-market-date]", formatDate(market.date, true));
  setText("[data-market-up]", formatNumber(market.up));
  setText("[data-market-up-small]", formatNumber(market.up));
  setText("[data-market-down-small]", formatNumber(market.down));
  setText("[data-market-average]", formatPercent(market.avg_pct, 2, true));
  setText("[data-market-turnover]", formatPercent(market.avg_turnover, 2));

  const upShare = Number(breadthPercent(market));
  const upBar = $("[data-breadth-up]");
  const downBar = $("[data-breadth-down]");
  if (upBar) upBar.style.width = `${upShare}%`;
  if (downBar) downBar.style.width = `${100 - upShare}%`;

  const sectorList = $("[data-sector-list]");
  if (sectorList) {
    const top = sectors.slice(0, 8);
    const max = Math.max(1, ...top.map((item) => Number(item.count || 0)));
    sectorList.innerHTML = top
      .map(
        (item) => `
          <div class="sector-item">
            <span class="sector-name" title="${escapeHtml(item.name)}">${escapeHtml(item.name)}</span>
            <span class="sector-track"><i style="width:${(Number(item.count) / max) * 100}%"></i></span>
            <strong>${formatNumber(item.count)}</strong>
          </div>
        `,
      )
      .join("");
  }
}

function renderBoards(boards) {
  setText("[data-board-title]", `${formatDate(boards[0]?.date, true)} · ${boards.length} 家`);
  renderBoardRows(boards);
}

function renderBoardRows(boards) {
  const tbody = $("[data-board-rows]");
  if (!tbody) return;
  const query = state.boardSearch.toLowerCase();
  const filtered = boards.filter((item) =>
    [item.name, item.code, item.industry]
      .map((value) => String(value || "").toLowerCase())
      .some((value) => value.includes(query)),
  );
  tbody.innerHTML = filtered
    .map(
      (item) => `
        <tr>
          <td>
            <div class="stock-cell">
              <strong>${escapeHtml(item.name || "--")}</strong>
              <span>${escapeHtml(item.code || "--")}</span>
            </div>
          </td>
          <td>${escapeHtml(item.industry || "未归类")}</td>
          <td><span class="board-stat">${escapeHtml(item.stat_label || item.stat || "--")}</span></td>
          <td><span class="board-streak ${Number(item.streak) >= 3 ? "is-high" : ""}">${
            Number(item.streak) > 0 ? `${formatNumber(item.streak)}连板` : "--"
          }</span>${
            Number(item.bomb_count) > 0 ? `<span class="bomb-warning">炸${item.bomb_count}</span>` : ""
          }</td>
          <td class="numeric ${Number(item.pct) > 0 ? "positive" : ""}">${formatPercent(item.pct, 2, true)}</td>
          <td class="numeric">${formatPercent(item.turnover, 1)}</td>
          <td class="numeric">${formatAmount(item.amount)}</td>
          <td class="numeric">${formatSealTime(item.seal_time)}</td>
        </tr>
      `,
    )
    .join("");
}

function renderStrategy(strategy) {
  const reasons = $("[data-fail-reasons]");
  if (reasons) {
    const items = strategy.fail_reasons.slice(0, 6);
    const max = Math.max(1, ...items.map((item) => Number(item.count || 0)));
    reasons.innerHTML = items
      .map(
        (item) => `
          <div class="reason-item">
            <span>${escapeHtml(item.reason)}</span>
            <span class="reason-track"><i style="width:${(Number(item.count) / max) * 100}%"></i></span>
            <strong>${formatNumber(item.count)}</strong>
          </div>
        `,
      )
      .join("");
  }

  const types = $("[data-push-types]");
  if (types) {
    const items = strategy.push_types.slice(0, 7);
    const max = Math.max(1, ...items.map((item) => Number(item.hit_rate || 0)));
    types.innerHTML = items
      .map(
        (item) => `
          <div class="type-item">
            <span>${escapeHtml(item.type)}</span>
            <span class="type-track"><i style="width:${(Number(item.hit_rate) / max) * 100}%"></i></span>
            <strong>${formatPercent(item.hit_rate)}</strong>
          </div>
        `,
      )
      .join("");
  }
}

function renderTracking(tracking) {
  const list = $("[data-tracking-list]");
  if (!list) return;
  if (!tracking.length) {
    list.innerHTML = '<p class="loading-copy">当前没有活跃跟踪标的。</p>';
    return;
  }
  list.innerHTML = tracking
    .slice(0, 8)
    .map(
      (item) => `
        <div class="tracking-item">
          <div class="tracking-name">
            <strong>${escapeHtml(item.name || "--")}</strong>
            <span>${escapeHtml(item.industry || "未归类")} · ${formatDate(item.push_date)}</span>
          </div>
          <span class="tracking-score">${formatNumber(item.push_score)}</span>
        </div>
      `,
    )
    .join("");
}

function renderLoadError() {
  const list = $("[data-candidate-list]");
  if (list) {
    list.innerHTML = `
      <div class="empty-state">
        <span aria-hidden="true">!</span>
        <h3>看板数据暂时无法读取</h3>
        <p>请确认管理员已经登录并发布最新数据，然后刷新页面重试。</p>
        <button class="button button-secondary" type="button" data-retry>重新加载</button>
      </div>
    `;
    $("[data-retry]", list)?.addEventListener("click", () => location.reload());
  }
  setText("[data-briefing-title]", "看板数据尚未加载");
  setText("[data-briefing-body]", "请登录后检查数据权限，或联系管理员发布最新数据。");
}

function openModal(dialog) {
  if (!dialog) return;
  if (typeof dialog.showModal === "function") dialog.showModal();
  else dialog.setAttribute("open", "");
  document.body.style.overflow = "hidden";
}

function closeModal(dialog) {
  if (!dialog) return;
  if (typeof dialog.close === "function") dialog.close();
  else dialog.removeAttribute("open");
  document.body.style.overflow = "";
}

function bindGlobalControls() {
  $("[data-theme-toggle]")?.addEventListener("click", () => {
    const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = next;
    localStorage.setItem("duanxian-theme", next);
  });

  const header = $("[data-header]");
  const updateHeader = () => header?.classList.toggle("is-scrolled", window.scrollY > 16);
  updateHeader();
  window.addEventListener("scroll", updateHeader, { passive: true });

  $$("[data-open-guide]").forEach((button) =>
    button.addEventListener("click", () => openModal($("#guide-modal"))),
  );
  $$("[data-open-deploy]").forEach((button) =>
    button.addEventListener("click", () => openModal($("#deploy-modal"))),
  );
  $$("[data-close-modal]").forEach((button) =>
    button.addEventListener("click", () => closeModal(button.closest("dialog"))),
  );
  $$("dialog").forEach((dialog) => {
    dialog.addEventListener("click", (event) => {
      if (event.target === dialog) closeModal(dialog);
    });
    dialog.addEventListener("cancel", () => {
      document.body.style.overflow = "";
    });
    dialog.addEventListener("close", () => {
      document.body.style.overflow = "";
    });
  });

  $("[data-copy-link]")?.addEventListener("click", async () => {
    const url = `${location.origin}${location.pathname}#signals`;
    try {
      await navigator.clipboard.writeText(url);
      showToast("看板链接已复制");
    } catch {
      showToast("浏览器未允许复制，请手动复制地址栏");
    }
  });

  $("[data-expand-review]")?.addEventListener("click", (event) => {
    const card = event.currentTarget.closest(".replay-card");
    state.reviewExpanded = !state.reviewExpanded;
    card?.classList.toggle("is-expanded", state.reviewExpanded);
    event.currentTarget.textContent = state.reviewExpanded ? "收起复盘" : "阅读完整复盘";
  });

  $("[data-expand-morning]")?.addEventListener("click", (event) => {
    const panel = event.currentTarget.closest(".morning-panel");
    const expanded = panel?.classList.toggle("is-expanded");
    event.currentTarget.textContent = expanded ? "收起完整推送" : "展开完整推送";
  });

  $("[data-board-search]")?.addEventListener("input", (event) => {
    state.boardSearch = event.target.value.trim();
    if (state.data) renderBoardRows(state.data.latest_boards);
  });
}

document.addEventListener("DOMContentLoaded", () => {
  bindGlobalControls();
  window.DuanxianAuth?.init({
    onAuthorized: (payload) => {
      state.data = payload;
      hydratePage(payload);
    },
  });
});
