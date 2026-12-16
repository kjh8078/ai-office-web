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
  const MSG_SENDER_KEY = "ai_office_messenger_sender";
  const MSG_MENTION_KEY = "ai_office_messenger_mention";
  const MSG_LIMIT = 60;

  let directiveTimer = null;
  let roomTimer = null;
  let messengerTimer = null;

  let messengerSeenIds = new Set();
  let messengerHydrated = false;

  const $ = (id) => document.getElementById(id);

  function getToken() { return sessionStorage.getItem(SESSION_KEY) || ""; }
  // 릴레이 키는 탭/브라우저 세션이 바뀌어도 로그인이 유지되도록 localStorage에 보관한다.
  function getRelayKey() {
    try { return localStorage.getItem(RELAY_KEY) || ""; } catch (e) { return ""; }
  }
  function setRelayKey(key) {
    try { localStorage.setItem(RELAY_KEY, key); } catch (e) { /* 저장 차단 환경 무시 */ }
  }
  function clearRelayKey() {
    try { localStorage.removeItem(RELAY_KEY); } catch (e) { /* 무시 */ }
  }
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
    $("user-email").textContent = sessionStorage.getItem(EMAIL_KEY) || (getRelayKey() ? "릴레이 키 로그인" : "");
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
    messengerTimer = setInterval(() => {
      const panel = $("tab-messenger");
      if (panel && panel.classList.contains("active")) loadMessenger();
    }, 20000);
  }

  function stopPolling() {
    if (directiveTimer) clearInterval(directiveTimer);
    if (roomTimer) clearInterval(roomTimer);
    if (messengerTimer) clearInterval(messengerTimer);
    directiveTimer = null;
    roomTimer = null;
    messengerTimer = null;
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

  /* ---------- 📡 사단 메신저 ---------- */

  const MSG_AVATARS = {
    "버드": { emoji: "🐦", cls: "bird" },
    "정호": { emoji: "👑", cls: "owner" },
    "주원": { emoji: "🙂", cls: "user" },
    "쭤니": { emoji: "🌀", cls: "zzuoni" },
    "자두": { emoji: "🍑", cls: "pickle" },
    "뮤즈": { emoji: "🎨", cls: "muse" },
    "와뮤": { emoji: "🌙", cls: "wamu" },
    "키링": { emoji: "🔑", cls: "keyring" },
  };

  function senderStyle(name) {
    const key = String(name || "").trim();
    if (MSG_AVATARS[key]) return MSG_AVATARS[key];
    if (key === "피클") return MSG_AVATARS["자두"];
    if (key === "메타 뮤즈" || key === "메타뮤즈") return MSG_AVATARS["뮤즈"];
    return { emoji: "💬", cls: "" };
  }

  function fmtDay(iso) {
    if (!iso) return "";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "";
    return d.toLocaleDateString("ko-KR", { month: "long", day: "numeric", weekday: "short" });
  }

  function getMsgSender() {
    const el = $("messenger-sender");
    return (el && el.value) || sessionStorage.getItem(MSG_SENDER_KEY) || "버드";
  }

  function getMsgMention() {
    const el = $("messenger-mention");
    return (el && el.value) || sessionStorage.getItem(MSG_MENTION_KEY) || "전체";
  }

  function renderMessenger(msgs) {
    const feed = $("messenger-feed");
    if (!feed) return;
    feed.innerHTML = "";

    if (!msgs.length) {
      const empty = document.createElement("p");
      empty.className = "messenger-empty";
      empty.textContent = "아직 사단 메신저에 남은 메시지가 없습니다.";
      feed.appendChild(empty);
      return;
    }

    let lastDay = "";
    for (const m of msgs) {
      const day = fmtDay(m.created_at);
      if (day && day !== lastDay) {
        const dEl = document.createElement("div");
        dEl.className = "msg-day";
        dEl.textContent = day;
        feed.appendChild(dEl);
        lastDay = day;
      }

      const style = senderStyle(m.sender);
      const card = document.createElement("div");
      card.className = "msg-card";
      card.dataset.id = m.id || "";

      const avatar = document.createElement("span");
      avatar.className = `msg-avatar ${style.cls}`.trim();
      avatar.textContent = style.emoji;

      const body = document.createElement("div");
      body.className = "msg-body";

      const head = document.createElement("div");
      head.className = "msg-head";
      const senderEl = document.createElement("span");
      senderEl.className = "msg-sender";
      senderEl.textContent = m.sender || "(이름 없음)";
      head.appendChild(senderEl);

      if (m.mention) {
        const chip = document.createElement("span");
        chip.className = m.mention === "전체" ? "msg-mention all" : "msg-mention";
        chip.textContent = `@${m.mention}`;
        head.appendChild(chip);
      }

      const timeEl = document.createElement("span");
      timeEl.className = "msg-time";
      timeEl.textContent = fmtTime(m.created_at);
      head.appendChild(timeEl);

      const textEl = document.createElement("div");
      textEl.className = "msg-text";
      textEl.textContent = m.text || "";

      body.appendChild(head);
      if (m.reply_to) {
        const rp = document.createElement("span");
        rp.className = "msg-reply";
        rp.textContent = "↩ 이전 메시지에 답장";
        body.appendChild(rp);
      }
      body.appendChild(textEl);

      card.appendChild(avatar);
      card.appendChild(body);
      feed.appendChild(card);
    }
  }

  async function loadMessenger(forceScroll) {
    const feed = $("messenger-feed");
    if (!feed) return;
    const atBottom = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 48;

    try {
      const data = await api(`/api/messenger/messages?limit=${MSG_LIMIT}`);
      const all = Array.isArray(data) ? data : (data.messages || []);
      const msgs = all.slice(-MSG_LIMIT);

      let newCount = 0;
      if (messengerHydrated) {
        for (const m of msgs) if (!messengerSeenIds.has(m.id)) newCount += 1;
      }
      messengerSeenIds = new Set(msgs.map((m) => m.id));

      renderMessenger(msgs);

      const newest = msgs.length ? fmtTime(msgs[msgs.length - 1].created_at) : "—";
      const statusEl = $("messenger-status");
      if (statusEl) {
        const base = `메시지 ${msgs.length}건 · 최근 ${newest} · 동기화 ${fmtTime(new Date().toISOString())}`;
        statusEl.textContent = newCount > 0 && !atBottom ? `새 메시지 ${newCount}건 · ${base}` : base;
      }

      if (forceScroll || !messengerHydrated || atBottom || newCount > 0) {
        feed.scrollTop = feed.scrollHeight;
      }
      messengerHydrated = true;
    } catch (e) {
      const statusEl = $("messenger-status");
      if (statusEl) statusEl.textContent = "사단 메신저 동기화 오류";
    }
  }

  async function sendMessenger() {
    const input = $("messenger-input");
    const text = input.value.trim();
    if (!text) {
      input.focus();
      return;
    }
    const sender = getMsgSender();
    const mention = getMsgMention();
    const btn = $("btn-send-messenger");
    const hint = $("messenger-hint");
    btn.disabled = true;
    if (hint) hint.textContent = "전송 중…";
    try {
      await api("/api/messenger/send", {
        method: "POST",
        body: JSON.stringify({ sender, mention, text }),
      });
      input.value = "";
      if (hint) hint.textContent = `${sender} → ${mention} 전송 완료`;
      await loadMessenger(true);
    } catch (e) {
      if (hint) hint.textContent = `전송 실패: ${e.message || "알 수 없는 오류"}`;
    } finally {
      btn.disabled = false;
    }
  }

  function refreshAll() {
    loadDirectives();
    loadRoomFeed();
    loadMessenger();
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
      if (btn.dataset.tab === "messenger") loadMessenger(true);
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

  // 사단 메신저
  $("btn-messenger-refresh").addEventListener("click", () => loadMessenger(true));
  $("btn-send-messenger").addEventListener("click", sendMessenger);
  $("messenger-input").addEventListener("keydown", (e) => {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      sendMessenger();
    }
  });
  $("messenger-sender").addEventListener("change", (e) => {
    sessionStorage.setItem(MSG_SENDER_KEY, e.target.value);
    const hint = $("messenger-hint");
    if (hint) hint.textContent = `${e.target.value} 이름으로 메시지를 남깁니다.`;
  });
  $("messenger-mention").addEventListener("change", (e) => {
    sessionStorage.setItem(MSG_MENTION_KEY, e.target.value);
  });

  // 마지막으로 선택한 발신자/멘션 복원
  (function restoreMessengerChoices() {
    const savedSender = sessionStorage.getItem(MSG_SENDER_KEY);
    if (savedSender) {
      const sel = $("messenger-sender");
      if ([...sel.options].some((o) => o.value === savedSender)) sel.value = savedSender;
    }
    const savedMention = sessionStorage.getItem(MSG_MENTION_KEY);
    if (savedMention) {
      const sel = $("messenger-mention");
      if ([...sel.options].some((o) => o.value === savedMention)) sel.value = savedMention;
    }
  })();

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
