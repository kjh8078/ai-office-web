(function () {
  const cfg = window.AI_OFFICE_CONFIG || {};
  const RELAY_URL = (cfg.RELAY_URL || "").replace(/\/+$/, "");
  const CLIENT_ID = cfg.GOOGLE_CLIENT_ID || "";

  const SESSION_KEY = "ai_office_session_token";
  const EMAIL_KEY = "ai_office_user_email";
  const RELAY_KEY = "ai_office_relay_key";
  const MODE_KEY = "ai_office_meeting_mode";
  const TURNS_KEY = "ai_office_meeting_turns";
  const HIDDEN_BEFORE_KEY = "ai_office_hidden_before";

  let directiveTimer = null;
  let roomTimer = null;

  const $ = (id) => document.getElementById(id);

  function getToken() { return sessionStorage.getItem(SESSION_KEY) || ""; }
  function getRelayKey() { return sessionStorage.getItem(RELAY_KEY) || ""; }
  function setRelayKey(key) { sessionStorage.setItem(RELAY_KEY, key); }
  function clearRelayKey() { sessionStorage.removeItem(RELAY_KEY); }
  function setSession(token, email) {
    sessionStorage.setItem(SESSION_KEY, token);
    sessionStorage.setItem(EMAIL_KEY, email || "");
  }
  function clearSession() {
    sessionStorage.removeItem(SESSION_KEY);
    sessionStorage.removeItem(EMAIL_KEY);
  }

  async function api(path, opts = {}) {
    const token = getToken();
    const relayKey = getRelayKey();
    const res = await fetch(RELAY_URL + path, {
      ...opts,
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(relayKey ? { "X-API-Key": relayKey } : {}),
        ...(opts.headers || {}),
      },
    });
    if (res.status === 401) {
      logout("세션이 만료되었습니다. 다시 로그인해 주세요.");
      throw new Error("Unauthorized");
    }
    if (!res.ok) {
      const text = await res.text();
      throw new Error(text || `HTTP ${res.status}`);
    }
    return res.json();
  }

  function showLogin(errMsg) {
    $("login-screen").classList.remove("hidden");
    $("app-shell").classList.add("hidden");
    const errEl = $("login-error");
    if (errMsg) {
      errEl.textContent = errMsg;
      errEl.classList.remove("hidden");
    } else {
      errEl.classList.add("hidden");
    }
    stopPolling();
  }

  function showApp() {
    $("login-screen").classList.add("hidden");
    $("app-shell").classList.remove("hidden");
    $("user-email").textContent = sessionStorage.getItem(EMAIL_KEY) || "";
    syncModeUI();
    refreshAll();
    startPolling();
  }

  function logout(msg) {
    clearSession();
    clearRelayKey();
    const keyInput = $("relay-key-input");
    if (keyInput) keyInput.value = "";
    showLogin(msg || "");
  }

  function startPolling() {
    stopPolling();
    directiveTimer = setInterval(loadDirectives, 25000);
    roomTimer = setInterval(loadRoomFeed, 28000);
  }

  function stopPolling() {
    if (directiveTimer) clearInterval(directiveTimer);
    if (roomTimer) clearInterval(roomTimer);
    directiveTimer = null;
    roomTimer = null;
  }

  function stripMeetingPrefix(text) {
    const m = String(text || "").match(/^\[자동 회의 \d+\/\d+\]\s*주제:\s*([^\n]+)\n*([\s\S]*)$/);
    if (!m) return String(text || "");
    const topic = m[1].trim();
    const rest = m[2].trim();
    return rest && rest !== topic ? `${topic}\n\n${rest}` : topic;
  }

  function fmtTime(iso) {
    if (!iso) return "";
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? "" : d.toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit" });
  }

  async function loadDirectives() {
    try {
      const data = await api("/api/agent-chat/feed");
      const items = (data.items || []).filter((it) => !it.meeting_id).slice(-20).reverse();
      const unacked = items.filter((it) => it.status === "done" && !it.acked).map((it) => it.id);
      if (unacked.length > 0) {
        api("/api/muse-chat/ack", { method: "POST", body: JSON.stringify({ ids: unacked }) }).catch(() => {});
      }
      const list = $("directive-list");
      list.innerHTML = "";
      if (items.length === 0) {
        list.innerHTML = '<p class="muted">아직 보낸 지시가 없습니다.</p>';
      } else {
        for (const it of items) {
          const card = document.createElement("div");
          card.className = "directive-item";
          const who = it.source === "pickle" ? "피클 AI (자두)" : "메타 뮤즈";
          const st = it.status === "done" ? "답변 완료" : "대기 중";
          card.innerHTML = `
            <div class="directive-meta"><span>${who} · ${fmtTime(it.created_at)}</span><span>${st}</span></div>
            <div class="directive-q"></div>
            ${it.reply ? '<div class="directive-a"></div>' : ""}
          `;
          card.querySelector(".directive-q").textContent = it.message;
          if (it.reply) card.querySelector(".directive-a").textContent = it.reply;
          list.appendChild(card);
        }
      }
      $("directive-status").textContent = `업데이트 ${fmtTime(new Date().toISOString())}`;
    } catch (e) {
      $("directive-status").textContent = "동기화 오류";
    }
  }

  async function loadRoomFeed() {
    try {
      const data = await api("/api/agent-chat/feed");
      const hiddenBefore = sessionStorage.getItem(HIDDEN_BEFORE_KEY) || "";
      $("btn-room-restore").classList.toggle("hidden", !hiddenBefore);

      const items = (data.items || []).filter((it) => !hiddenBefore || (it.created_at || "") > hiddenBefore);
      const feed = $("chat-feed");
      feed.innerHTML = "";

      let hasPending = false;
      for (const it of items) {
        const isMeeting = Boolean(it.meeting_id);
        const turn = it.turn_index || 1;
        const maxTurns = it.max_turns || 1;

        if (!isMeeting || turn === 1) {
          // 사용자 말풍선 (오른쪽 노랑)
          const row = document.createElement("div");
          row.className = "msg-row me";
          const bubble = document.createElement("div");
          bubble.className = "bubble me";
          bubble.textContent = isMeeting ? stripMeetingPrefix(it.message) : it.message;
          const sub = document.createElement("div");
          sub.className = "msg-sub";
          if (isMeeting) {
            const b = document.createElement("span");
            b.className = "turn-badge";
            b.textContent = `회의 ${turn}/${maxTurns}`;
            sub.appendChild(b);
          }
          const t = document.createElement("span");
          t.textContent = fmtTime(it.created_at);
          sub.appendChild(t);
          row.appendChild(bubble);
          row.appendChild(sub);
          feed.appendChild(row);
        } else {
          // 2턴 이후 중계문: 가운데 한 줄 배지로 접기
          const targetName = it.source === "pickle" ? "피클AI" : "뮤즈";
          const relay = document.createElement("div");
          relay.className = "relay-line";
          relay.textContent = `🤝 회의 ${turn}/${maxTurns} · ${targetName}에게 전달 중`;
          feed.appendChild(relay);
        }

        if (it.status === "pending") hasPending = true;

        if (it.reply) {
          const isPickle = it.source === "pickle";
          const row = document.createElement("div");
          row.className = "msg-row agent";
          row.innerHTML = `
            <div class="agent-head">
              <span class="avatar ${isPickle ? "pickle" : "muse"}">${isPickle ? "🍑" : "🎨"}</span>
              <span>${isPickle ? "피클 AI (자두)" : "메타 뮤즈"}</span>
            </div>
            <div class="bubble ${isPickle ? "pickle" : "muse"}"></div>
            <div class="msg-sub"></div>
          `;
          row.querySelector(".bubble").textContent = it.reply;
          const sub = row.querySelector(".msg-sub");
          if (isMeeting) {
            const b = document.createElement("span");
            b.className = "turn-badge";
            b.textContent = `회의 ${turn}/${maxTurns}`;
            sub.appendChild(b);
          }
          const t = document.createElement("span");
          t.textContent = fmtTime(it.replied_at);
          sub.appendChild(t);
          feed.appendChild(row);
        }
      }
      $("room-status").textContent = hasPending ? "다음 답변을 기다려요 · 28초 동기화" : `대화 동기화 완료 (${fmtTime(new Date().toISOString())})`;
      feed.scrollTop = feed.scrollHeight;
    } catch (e) {
      $("room-status").textContent = "동기화 오류";
    }
  }

  function refreshAll() {
    loadDirectives();
    loadRoomFeed();
  }

  function getModeState() {
    const mode = sessionStorage.getItem(MODE_KEY) || "once";
    const turns = parseInt(sessionStorage.getItem(TURNS_KEY) || "4", 10);
    return { mode, turns: [4, 6, 8].includes(turns) ? turns : 4 };
  }

  function syncModeUI() {
    const { mode, turns } = getModeState();
    const isMeeting = mode === "meeting";
    $("mode-once").classList.toggle("active", !isMeeting);
    $("mode-meeting").classList.toggle("active", isMeeting);
    $("turn-pills").classList.toggle("hidden", !isMeeting);
    document.querySelectorAll(".turn-pill").forEach((el) => {
      el.classList.toggle("active", parseInt(el.dataset.turns, 10) === turns);
    });
    if (isMeeting) {
      $("composer-hint").textContent = `뮤즈 ↔ 피클이 ${turns}턴 자동 회의를 진행하고 마지막 턴에서 멈춥니다.`;
      $("room-input").placeholder = `${turns}턴 자동 회의 주제를 입력하세요...`;
    } else {
      $("composer-hint").textContent = "뮤즈에게 1회 질문을 보냅니다.";
      $("room-input").placeholder = "1회 질문을 입력하세요...";
    }
  }

  async function sendDirective() {
    const msg = $("directive-input").value.trim();
    if (!msg) return;
    const target = document.querySelector('input[name="directive-target"]:checked').value;
    $("btn-send-directive").disabled = true;
    try {
      await api("/api/muse-chat/send", {
        method: "POST",
        body: JSON.stringify({ message: msg, source: target, meeting_turns: 1 }),
      });
      $("directive-input").value = "";
      await loadDirectives();
    } finally {
      $("btn-send-directive").disabled = false;
    }
  }

  async function sendRoom() {
    const msg = $("room-input").value.trim();
    if (!msg) return;
    const { mode, turns } = getModeState();
    const meetingTurns = mode === "meeting" ? turns : 1;
    $("btn-send-room").disabled = true;
    try {
      await api("/api/muse-chat/send", {
        method: "POST",
        body: JSON.stringify({
          message: msg,
          source: "agent-room",
          meeting_turns: meetingTurns,
          topic: mode === "meeting" ? msg : null,
        }),
      });
      $("room-input").value = "";
      await loadRoomFeed();
    } finally {
      $("btn-send-room").disabled = false;
    }
  }

  // 이벤트 바인딩
  document.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".tab-btn").forEach((b) => b.classList.remove("active"));
      document.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("active"));
      btn.classList.add("active");
      $("tab-" + btn.dataset.tab).classList.add("active");
    });
  });

  $("mode-once").addEventListener("click", () => {
    sessionStorage.setItem(MODE_KEY, "once");
    syncModeUI();
  });
  $("mode-meeting").addEventListener("click", () => {
    sessionStorage.setItem(MODE_KEY, "meeting");
    syncModeUI();
  });
  document.querySelectorAll(".turn-pill").forEach((btn) => {
    btn.addEventListener("click", () => {
      sessionStorage.setItem(TURNS_KEY, btn.dataset.turns);
      syncModeUI();
    });
  });

  $("btn-send-directive").addEventListener("click", sendDirective);
  $("btn-send-room").addEventListener("click", sendRoom);
  $("btn-refresh").addEventListener("click", refreshAll);
  $("btn-logout").addEventListener("click", () => logout(""));
  $("relay-login-form").addEventListener("submit", (e) => {
    e.preventDefault();
    loginWithRelayKey();
  });
  $("btn-room-clear").addEventListener("click", () => {
    sessionStorage.setItem(HIDDEN_BEFORE_KEY, new Date().toISOString());
    loadRoomFeed();
  });
  $("btn-room-restore").addEventListener("click", () => {
    sessionStorage.removeItem(HIDDEN_BEFORE_KEY);
    loadRoomFeed();
  });

  async function loginWithRelayKey() {
    const input = $("relay-key-input");
    const key = input.value.trim();
    if (!key) {
      showLogin("릴레이 키를 입력해 주세요.");
      return;
    }
    $("btn-relay-login").disabled = true;
    try {
      const res = await fetch(RELAY_URL + "/api/messenger/messages?limit=1", {
        method: "GET",
        headers: { "X-API-Key": key },
      });
      if (!res.ok) {
        clearRelayKey();
        input.value = "";
        showLogin(res.status === 401 || res.status === 403 ? "릴레이 키가 올바르지 않습니다." : `릴레이 키 확인에 실패했습니다. (HTTP ${res.status})`);
        return;
      }
      sessionStorage.removeItem(SESSION_KEY);
      setRelayKey(key);
      sessionStorage.setItem(EMAIL_KEY, "릴레이 키 로그인");
      input.value = "";
      showApp();
    } catch (e) {
      clearRelayKey();
      input.value = "";
      showLogin("릴레이 키 확인 중 오류가 발생했습니다.");
    } finally {
      $("btn-relay-login").disabled = false;
    }
  }

  window.handleGoogleCredential = async function (response) {
    try {
      const res = await fetch(RELAY_URL + "/api/auth/google", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id_token: response.credential }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || "로그인 실패");
      clearRelayKey();
      setSession(data.token, data.email);
      showApp();
    } catch (e) {
      showLogin(e.message || "로그인에 실패했습니다.");
    }
  };

  window.addEventListener("load", () => {
    if (window.google && window.google.accounts && CLIENT_ID && !CLIENT_ID.startsWith("YOUR_")) {
      window.google.accounts.id.initialize({
        client_id: CLIENT_ID,
        callback: window.handleGoogleCredential,
      });
      window.google.accounts.id.renderButton($("g_id_signin"), {
        theme: "outline",
        size: "large",
        width: 280,
      });
    } else if (CLIENT_ID.startsWith("YOUR_")) {
      $("login-error").textContent = "config.js에 GOOGLE_CLIENT_ID와 RELAY_URL을 입력해 주세요.";
      $("login-error").classList.remove("hidden");
    }

    if (getToken() || getRelayKey()) {
      showApp();
    } else {
      showLogin("");
    }
  });
})();
