(() => {
  "use strict";

  const config = window.DUANXIAN_CONFIG || {};
  const SESSION_KEY = "duanxian-supabase-session-v1";
  const REQUEST_TIMEOUT = 20000;

  let session = null;
  let access = null;
  let pendingEmail = "";
  let onAuthorized = null;
  let initialized = false;
  let retryAction = "check";

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

  function assertConfigured() {
    if (!config.supabaseUrl || !config.supabaseKey) {
      throw new Error("Supabase 配置缺失，请检查 assets/config.js。");
    }
  }

  async function request(path, options = {}) {
    assertConfigured();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT);
    const token = options.token || config.supabaseKey;
    try {
      const response = await fetch(`${config.supabaseUrl}${path}`, {
        method: options.method || "GET",
        headers: {
          apikey: config.supabaseKey,
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          ...(options.headers || {}),
        },
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
        signal: controller.signal,
      });
      const text = await response.text();
      const data = text ? safeJson(text) : null;
      if (!response.ok) {
        const message =
          data?.msg ||
          data?.message ||
          data?.error_description ||
          data?.details ||
          data?.hint ||
          `请求失败（${response.status}）`;
        const error = new Error(message);
        error.status = response.status;
        error.code = data?.code;
        throw error;
      }
      return data;
    } catch (error) {
      if (error.name === "AbortError") throw new Error("连接超时，请检查网络后重试。");
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  function safeJson(text) {
    try {
      return JSON.parse(text);
    } catch {
      return { message: text };
    }
  }

  function readStoredSession() {
    try {
      const value = JSON.parse(localStorage.getItem(SESSION_KEY) || "null");
      return value?.access_token ? value : null;
    } catch {
      return null;
    }
  }

  function saveSession(value) {
    session = value;
    if (!value?.access_token) {
      localStorage.removeItem(SESSION_KEY);
      return;
    }
    if (!value.expires_at && value.expires_in) {
      value.expires_at = Math.floor(Date.now() / 1000) + Number(value.expires_in);
    }
    localStorage.setItem(SESSION_KEY, JSON.stringify(value));
  }

  async function refreshSession() {
    if (!session?.refresh_token) return null;
    const refreshed = await request("/auth/v1/token?grant_type=refresh_token", {
      method: "POST",
      body: { refresh_token: session.refresh_token },
    });
    saveSession(refreshed);
    return refreshed;
  }

  async function ensureSession() {
    if (!session) session = readStoredSession();
    if (!session) return null;
    if (session.expires_at && Number(session.expires_at) - 60 <= Date.now() / 1000) {
      return refreshSession();
    }
    return session;
  }

  async function rpc(name, body = {}) {
    const current = await ensureSession();
    if (!current) throw new Error("登录已过期，请重新验证邮箱。");
    return request(`/rest/v1/rpc/${name}`, {
      method: "POST",
      token: current.access_token,
      body,
    });
  }

  function showStep(name) {
    $$("[data-auth-step]").forEach((step) => {
      step.hidden = step.dataset.authStep !== name;
    });
  }

  function setMessage(message = "", isError = false) {
    const node = $("[data-auth-message]");
    if (!node) return;
    node.textContent = message;
    node.classList.toggle("is-error", isError);
  }

  function setBusy(form, busy, label) {
    const button = form?.querySelector('button[type="submit"]');
    if (!button) return;
    button.disabled = busy;
    const textNode = button.querySelector("span");
    if (textNode) textNode.textContent = busy ? label : button.dataset.idleLabel || textNode.textContent;
  }

  function showStatus(title, message, options = {}) {
    showStep("status");
    setMessage("");
    const step = $('[data-auth-step="status"]');
    const icon = $("[data-auth-status-icon]");
    const retry = $("[data-auth-retry]");
    const signOut = $("[data-auth-signout]");
    if (step) step.dataset.state = options.error ? "error" : "info";
    if (icon) icon.textContent = options.error ? "!" : "i";
    const titleNode = $("[data-auth-status-title]");
    const messageNode = $("[data-auth-status-message]");
    if (titleNode) titleNode.textContent = title;
    if (messageNode) messageNode.textContent = message;
    retryAction = options.action || "check";
    if (retry) {
      retry.hidden = !options.retry;
      retry.textContent = options.retryLabel || "重新检查";
    }
    if (signOut) signOut.hidden = !options.signOut;
  }

  async function sendOtp(email) {
    const redirectUrl = new URL(location.pathname, location.origin);
    await request(`/auth/v1/otp?redirect_to=${encodeURIComponent(redirectUrl.href)}`, {
      method: "POST",
      body: {
        email,
        create_user: true,
        gotrue_meta_security: {},
      },
    });
  }

  async function loginWithPassword(email, password) {
    const result = await request("/auth/v1/token?grant_type=password", {
      method: "POST",
      body: { email, password },
    });
    saveSession(result);
    return result;
  }

  async function signUpWithPassword(email, password) {
    const result = await request("/auth/v1/signup", {
      method: "POST",
      body: { email, password },
    });
    if (result?.access_token) {
      saveSession(result);
      return result;
    }
    throw new Error("账号已创建，但 Supabase 仍要求邮件确认。请在 Authentication → Sign In / Providers → Email 中关闭 Confirm email 后再试。");
  }

  async function verifyOtp(email, token) {
    const result = await request("/auth/v1/verify", {
      method: "POST",
      body: {
        email,
        token,
        type: "email",
      },
    });
    saveSession(result);
    return result;
  }

  async function authorize({ openAdminIfEmpty = false } = {}) {
    showStatus("正在检查访问权限", "正在连接成员数据库，请稍候…");
    try {
      access = await rpc("dashboard_access");
      if (!access?.is_allowed) {
        showStatus(
          "此邮箱尚未开通",
          `管理员还没有为 ${access?.email || pendingEmail || "此邮箱"} 开通看板权限。请联系管理员添加。`,
          { error: true, signOut: true, retry: true },
        );
        return;
      }

      updateAccountUi();
      const snapshot = await rpc("dashboard_current_snapshot");
      if (!snapshot) {
        if (access.is_admin && openAdminIfEmpty) {
          enterAdminSetup();
          return;
        }
        showStatus(
          "看板数据尚未发布",
          access.is_admin
            ? "你已经是管理员。打开成员中心，上传本机导出的 dashboard.json 即可发布。"
            : "管理员尚未发布今天的数据，请稍后再试。",
          {
            error: false,
            retry: true,
            retryLabel: access.is_admin ? "进入数据发布" : "重新检查",
            action: access.is_admin ? "admin" : "check",
            signOut: true,
          },
        );
        return;
      }

      unlockDashboard(snapshot);
    } catch (error) {
      handleAuthorizationError(error);
    }
  }

  function handleAuthorizationError(error) {
    console.error(error);
    if (/JWT|token|session|登录已过期/i.test(error.message || "")) {
      saveSession(null);
      showStatus("登录已过期", "请重新使用邮箱和密码登录。", {
        error: true,
        retry: false,
        signOut: false,
      });
      window.setTimeout(() => showStep("email"), 900);
      return;
    }
    if (error.status === 404 || /schema cache|does not exist|function/i.test(error.message || "")) {
      showStatus(
        "成员系统尚未初始化",
        "管理员需要在 Supabase SQL Editor 执行项目中的 supabase/schema.sql 和管理员配置脚本。",
        { error: true, retry: true, signOut: true },
      );
      return;
    }
    showStatus("暂时无法进入", error.message || "请稍后重试。", {
      error: true,
      retry: true,
      signOut: true,
    });
  }

  function unlockDashboard(payload) {
    document.body.classList.remove("auth-locked");
    const gate = $("[data-auth-gate]");
    if (gate) gate.hidden = true;
    setMessage("");
    onAuthorized?.(payload);
  }

  function enterAdminSetup() {
    document.body.classList.remove("auth-locked");
    const gate = $("[data-auth-gate]");
    if (gate) gate.hidden = true;
    updateAccountUi();
    openAccountModal();
    showToastLocal("请先上传 dashboard.json");
  }

  function updateAccountUi() {
    const email = access?.email || "";
    const isAdmin = Boolean(access?.is_admin);
    const button = $("[data-account-button]");
    const label = $("[data-account-label]");
    const emailNode = $("[data-account-email]");
    const roleNode = $("[data-account-role]");
    const avatar = $("[data-account-avatar]");
    const badge = $("[data-admin-badge]");
    const adminSection = $("[data-admin-section]");
    const publishSection = $("[data-publish-section]");

    if (button) button.hidden = !email;
    if (label) label.textContent = isAdmin ? "管理员" : "成员";
    if (emailNode) emailNode.textContent = email || "--";
    if (roleNode) roleNode.textContent = isAdmin ? "管理员账号" : "已授权成员";
    if (avatar) avatar.textContent = (email.slice(0, 1) || "研").toUpperCase();
    if (badge) badge.hidden = !isAdmin;
    if (adminSection) adminSection.hidden = !isAdmin;
    if (publishSection) publishSection.hidden = !isAdmin;
  }

  function openAccountModal() {
    const dialog = $("#account-modal");
    if (!dialog) return;
    updateAccountUi();
    if (typeof dialog.showModal === "function") dialog.showModal();
    else dialog.setAttribute("open", "");
    document.body.style.overflow = "hidden";
    if (access?.is_admin) loadMembers();
  }

  async function loadMembers() {
    const list = $("[data-member-list]");
    if (!list) return;
    list.innerHTML = '<p class="loading-copy">正在读取成员列表…</p>';
    try {
      const members = await rpc("dashboard_list_members");
      if (!Array.isArray(members) || members.length === 0) {
        list.innerHTML = '<p class="loading-copy">还没有添加其他成员。</p>';
        return;
      }
      list.innerHTML = members
        .map(
          (member) => `
            <div class="member-row">
              <div>
                <strong>${escapeHtml(member.email)}</strong>
                <span>${escapeHtml(member.note || "已授权成员")}</span>
              </div>
              ${
                member.email === access?.email
                  ? '<span class="tag tag-accent">本人</span>'
                  : `<button class="member-remove" type="button" data-remove-member="${escapeHtml(member.email)}">移除</button>`
              }
            </div>
          `,
        )
        .join("");
    } catch (error) {
      list.innerHTML = `<p class="loading-copy">${escapeHtml(error.message)}</p>`;
    }
  }

  async function addMember(form) {
    const formData = new FormData(form);
    const email = String(formData.get("email") || "").trim().toLowerCase();
    const note = String(formData.get("note") || "").trim();
    if (!email) return;
    setBusy(form, true, "添加中…");
    try {
      await rpc("dashboard_add_member", { p_email: email, p_note: note || null });
      form.reset();
      showToastLocal("成员邮箱已添加");
      await loadMembers();
    } catch (error) {
      showToastLocal(error.message, true);
    } finally {
      setBusy(form, false, "");
      const button = form.querySelector('button[type="submit"]');
      if (button) button.querySelector("span")?.remove();
      button.textContent = "添加成员";
    }
  }

  async function removeMember(email) {
    try {
      await rpc("dashboard_remove_member", { p_email: email });
      showToastLocal("访问权限已移除");
      await loadMembers();
    } catch (error) {
      showToastLocal(error.message, true);
    }
  }

  async function uploadSnapshot(input) {
    const file = input.files?.[0];
    if (!file) return;
    const label = $("[data-upload-label]");
    if (label) label.textContent = "正在读取…";
    try {
      if (file.size > 8 * 1024 * 1024) throw new Error("数据文件超过 8 MB。");
      const payload = JSON.parse(await file.text());
      if (!payload?.meta || !Array.isArray(payload?.candidates)) {
        throw new Error("这不是有效的 dashboard.json 文件。");
      }
      if (label) label.textContent = "正在上传…";
      const updatedAt = await rpc("dashboard_publish_snapshot", { p_payload: payload });
      $("[data-snapshot-updated]").textContent = `数据已发布：${formatTimestamp(updatedAt)}`;
      showToastLocal("看板数据已发布");
      onAuthorized?.(payload);
      const snapshotButton = $("[data-account-button]");
      if (snapshotButton) snapshotButton.hidden = false;
    } catch (error) {
      showToastLocal(error.message || "上传失败", true);
    } finally {
      input.value = "";
      if (label) label.textContent = "选择数据文件";
    }
  }

  function formatTimestamp(value) {
    const date = new Date(value);
    if (Number.isNaN(date.valueOf())) return "刚刚";
    return new Intl.DateTimeFormat("zh-CN", {
      timeZone: "Asia/Shanghai",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(date);
  }

  function escapeHtml(value) {
    return String(value ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#039;");
  }

  function showToastLocal(message, isError = false) {
    const toast = $("[data-toast]");
    if (!toast) return;
    toast.textContent = message;
    toast.style.background = isError ? "var(--warm)" : "";
    toast.classList.add("is-visible");
    window.clearTimeout(showToastLocal.timer);
    showToastLocal.timer = window.setTimeout(() => toast.classList.remove("is-visible"), 2400);
  }

  function signOut() {
    saveSession(null);
    access = null;
    pendingEmail = "";
    const button = $("[data-account-button]");
    if (button) button.hidden = true;
    const dialog = $("#account-modal");
    if (dialog?.open) dialog.close();
    document.body.style.overflow = "";
    document.body.classList.add("auth-locked");
    const gate = $("[data-auth-gate]");
    if (gate) gate.hidden = false;
    showStep("email");
    setMessage("你已退出登录。", false);
  }

  function bindAuthForms() {
    const loginForm = $("[data-login-form]");
    const signupForm = $("[data-signup-form]");
    const verifyForm = $("[data-verify-form]");
    const loginButton = loginForm?.querySelector('button[type="submit"]');
    const signupButton = signupForm?.querySelector('button[type="submit"]');
    const verifyButton = verifyForm?.querySelector('button[type="submit"]');
    if (loginButton) loginButton.dataset.idleLabel = "登录";
    if (signupButton) signupButton.dataset.idleLabel = "创建账号并登录";
    if (verifyButton) verifyButton.dataset.idleLabel = "验证并进入";

    loginForm?.addEventListener("submit", async (event) => {
      event.preventDefault();
      const formData = new FormData(loginForm);
      const email = String(formData.get("email") || "").trim().toLowerCase();
      const password = String(formData.get("password") || "");
      if (!email || !password) return;
      setBusy(loginForm, true, "登录中…");
      setMessage("");
      try {
        pendingEmail = email;
        await loginWithPassword(email, password);
        await authorize({ openAdminIfEmpty: true });
      } catch (error) {
        setMessage(friendlyAuthError(error), true);
      } finally {
        setBusy(loginForm, false, "");
        if (loginButton) loginButton.querySelector("span").textContent = "登录";
      }
    });

    signupForm?.addEventListener("submit", async (event) => {
      event.preventDefault();
      const formData = new FormData(signupForm);
      const email = String(formData.get("email") || "").trim().toLowerCase();
      const password = String(formData.get("password") || "");
      const confirmPassword = String(formData.get("confirmPassword") || "");
      if (!email || password.length < 8) {
        setMessage("密码至少需要 8 位。", true);
        return;
      }
      if (password !== confirmPassword) {
        setMessage("两次输入的密码不一致。", true);
        return;
      }
      setBusy(signupForm, true, "创建中…");
      setMessage("");
      try {
        pendingEmail = email;
        await signUpWithPassword(email, password);
        await authorize({ openAdminIfEmpty: true });
      } catch (error) {
        setMessage(friendlyAuthError(error), true);
      } finally {
        setBusy(signupForm, false, "");
        if (signupButton) signupButton.querySelector("span").textContent = "创建账号并登录";
      }
    });

    verifyForm?.addEventListener("submit", async (event) => {
      event.preventDefault();
      const token = String(new FormData(verifyForm).get("token") || "").replace(/\D/g, "");
      if (token.length !== 6) {
        setMessage("请输入 6 位数字验证码。", true);
        return;
      }
      setBusy(verifyForm, true, "验证中…");
      setMessage("");
      try {
        await verifyOtp(pendingEmail, token);
        await authorize({ openAdminIfEmpty: true });
      } catch (error) {
        setMessage(friendlyAuthError(error), true);
      } finally {
        setBusy(verifyForm, false, "");
        if (verifyButton) verifyButton.querySelector("span").textContent = "验证并进入";
      }
    });

    $("[data-auth-back]")?.addEventListener("click", () => {
      showStep("email");
      setMessage("");
    });

    $("[data-auth-show-signup]")?.addEventListener("click", () => {
      const loginEmail = $('[data-login-form] input[name="email"]')?.value || "";
      const signupEmail = $('[data-signup-form] input[name="email"]');
      if (signupEmail) signupEmail.value = loginEmail;
      showStep("signup");
      setMessage("");
    });

    $("[data-auth-show-login]")?.addEventListener("click", () => {
      const signupEmail = $('[data-signup-form] input[name="email"]')?.value || "";
      const loginEmail = $('[data-login-form] input[name="email"]');
      if (loginEmail) loginEmail.value = signupEmail;
      showStep("email");
      setMessage("");
    });

    $("[data-auth-retry]")?.addEventListener("click", async () => {
      if (retryAction === "email") {
        showStep("email");
        setMessage("");
      } else if (retryAction === "admin") {
        enterAdminSetup();
      } else {
        await authorize({ openAdminIfEmpty: false });
      }
    });

    $("[data-auth-signout]")?.addEventListener("click", signOut);
    $("[data-account-button]")?.addEventListener("click", openAccountModal);
    $("[data-logout]")?.addEventListener("click", signOut);

    $("[data-member-form]")?.addEventListener("submit", (event) => {
      event.preventDefault();
      addMember(event.currentTarget);
    });

    $("[data-member-list]")?.addEventListener("click", (event) => {
      const button = event.target.closest("[data-remove-member]");
      if (button) removeMember(button.dataset.removeMember);
    });

    $("[data-snapshot-file]")?.addEventListener("change", (event) => {
      uploadSnapshot(event.currentTarget);
    });
  }

  function setText(selector, value) {
    const node = $(selector);
    if (node) node.textContent = value;
  }

  function friendlyAuthError(error) {
    const message = error?.message || "操作失败，请稍后重试。";
    if (/rate limit|too many|频率/i.test(message)) return "发送过于频繁，请等待一分钟后重试。";
    if (/invalid.*token|token.*expired|otp/i.test(message)) return "验证码不正确或已过期，请重新获取。";
    if (/invalid login credentials/i.test(message)) return "邮箱或密码不正确。";
    if (/already registered|already exists/i.test(message)) return "这个邮箱已经设置过密码，请直接登录。";
    if (/password.*characters|password.*length/i.test(message)) return "密码至少需要 8 位。";
    if (/signups not allowed/i.test(message)) return "这个邮箱尚未被管理员开通。";
    return message;
  }

  async function init(callbacks = {}) {
    if (initialized) return;
    initialized = true;
    onAuthorized = callbacks.onAuthorized;
    bindAuthForms();
    const hashSession = consumeAuthHash();
    session = readStoredSession();
    if (hashSession || session) {
      showStatus("正在恢复登录", "正在验证本机会话，请稍候…");
      await authorize({ openAdminIfEmpty: true });
    } else {
      showStep("email");
    }
  }

  function consumeAuthHash() {
    if (!location.hash || location.hash.length < 2) return false;
    const params = new URLSearchParams(location.hash.slice(1));
    const errorDescription = params.get("error_description") || params.get("error");
    if (errorDescription) {
      history.replaceState(null, "", location.pathname + location.search);
      setMessage(friendlyAuthError(new Error(errorDescription.replaceAll("+", " "))), true);
      return false;
    }
    const accessToken = params.get("access_token");
    if (!accessToken) return false;

    const nextSession = {
      access_token: accessToken,
      refresh_token: params.get("refresh_token"),
      expires_in: Number(params.get("expires_in") || 3600),
      expires_at: Number(params.get("expires_at") || 0),
      token_type: params.get("token_type") || "bearer",
      user: null,
    };
    saveSession(nextSession);
    history.replaceState(null, "", location.pathname + location.search);
    return true;
  }

  window.DuanxianAuth = Object.freeze({ init });
})();
