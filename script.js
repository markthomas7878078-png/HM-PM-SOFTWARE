(() => {
  const THEMES = [
    { id: "theme-indigo", name: "Indigo", hex: "#4f46e5" },
    { id: "theme-emerald", name: "Emerald", hex: "#059669" },
    { id: "theme-ocean", name: "Ocean", hex: "#0284c7" },
    { id: "theme-crimson", name: "Crimson", hex: "#dc2626" },
    { id: "theme-amber", name: "Amber", hex: "#d97706" },
    { id: "theme-violet", name: "Violet", hex: "#7c3aed" },
    { id: "theme-teal", name: "Teal", hex: "#0d9488" },
    { id: "theme-rose", name: "Rose", hex: "#e11d48" },
    { id: "theme-slate", name: "Slate", hex: "#334155" },
    { id: "theme-forest", name: "Forest", hex: "#15803d" }
  ];

  const QUESTION_TYPES = [
    "MCQs", "Short Questions", "Long Questions", "Fill in the Blanks",
    "True or False", "Match the Columns", "Mathematical Problems",
    "Addition", "Subtraction", "Multiplication", "Division",
    "Word Problems", "Translation", "Paragraphs", "Essays",
    "Other Questions", "Unclassified"
  ];

  const state = {
    supabase: null,
    isConfigured: false,
    user: null,
    profile: null,
    school: { school_name: "", campus_name: "", logo_url: "" },
    authMode: "login",
    imageQueue: [],
    extractedQuestions: [],
    paperQuestions: [],
    marksDivision: [],
    questionBank: [],
    myPapers: [],
    pendingLogoFile: null,
    activePaperId: null
  };

  function toast(msg, type = "info") {
    const colors = { info: "bg-slate-900", success: "bg-emerald-700", error: "bg-red-700", warn: "bg-amber-700" };
    const el = document.createElement("div");
    el.className = `${colors[type] || colors.info} text-white text-sm px-4 py-3 rounded-xl shadow-lg`;
    el.textContent = msg;
    document.getElementById("toast-container").appendChild(el);
    setTimeout(() => el.remove(), 4800);
  }

  function escapeHtml(str = "") {
    return String(str).replace(/[&<>"']/g, m => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[m]));
  }

  function typesetMath() {
    if (window.MathJax && window.MathJax.typesetPromise) {
      window.MathJax.typesetPromise().catch(() => {});
    }
  }

  async function init() {
    document.getElementById("footer-year").textContent = new Date().getFullYear();
    renderThemeSelectors();

    const cfg = window.APP_CONFIG || {};
    if (!cfg.SUPABASE_URL || cfg.SUPABASE_URL.includes("YOUR_PROJECT_REF") || !cfg.SUPABASE_ANON_KEY || cfg.SUPABASE_ANON_KEY.includes("YOUR_SUPABASE")) {
      state.isConfigured = false;
      document.getElementById("config-warning-banner").classList.remove("hidden");
    } else {
      state.isConfigured = true;
      state.supabase = window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY);
      await checkSession();
    }

    document.getElementById("ocr-file-input").addEventListener("change", handleImageFiles);
    document.getElementById("ocr-camera-input").addEventListener("change", handleImageFiles);
  }

  async function checkSession() {
    const { data: { session } } = await state.supabase.auth.getSession();
    if (!session) return navigate("landing");
    state.user = session.user;

    const { data: adminRow } = await state.supabase
      .from("admin_accounts")
      .select("*")
      .eq("id", state.user.id)
      .maybeSingle();

    if (adminRow) {
      navigate("admin");
      await loadAdminDashboard();
      return;
    }

    const { data: profile } = await state.supabase
      .from("teacher_profiles")
      .select("*")
      .eq("id", state.user.id)
      .maybeSingle();

    if (!profile || profile.status !== "active") {
      await state.supabase.auth.signOut();
      toast(profile?.status === "pending"
        ? "Your account is still awaiting administrator approval."
        : "Your account is not active. Contact the administrator.", "warn");
      return navigate("landing");
    }

    state.profile = profile;
    applyTheme(profile.preferred_theme || "theme-indigo");
    document.getElementById("sidebar-teacher-name").textContent = profile.full_name;
    navigate("teacher");
    await loadTeacherData();
  }

  function navigate(view) {
    ["landing", "teacher", "admin"].forEach(v => {
      document.getElementById(`view-${v}`).classList.toggle("hidden", v !== view);
    });
  }

  function openAuthModal(mode) {
    state.authMode = mode;
    const titles = { login: "Teacher Login", register: "Teacher Registration", "admin-login": "Administrator Login" };
    document.getElementById("auth-modal-title").textContent = titles[mode];
    document.getElementById("auth-name-wrap").classList.toggle("hidden", mode !== "register");
    document.getElementById("auth-confirm-wrap").classList.toggle("hidden", mode !== "register");
    document.getElementById("auth-feedback").classList.add("hidden");
    document.getElementById("auth-form").reset();
    document.getElementById("auth-modal").classList.remove("hidden");
  }

  function closeAuthModal() {
    document.getElementById("auth-modal").classList.add("hidden");
  }

  async function handleAuthSubmit(e) {
    e.preventDefault();
    if (!state.isConfigured) {
      return showAuthFeedback("Supabase is not configured in config.js. Real authentication cannot run until configured.", true);
    }

    const email = document.getElementById("auth-email").value.trim().toLowerCase();
    const password = document.getElementById("auth-password").value;
    const btn = document.getElementById("auth-submit-btn");
    btn.disabled = true;

    try {
      if (state.authMode === "register") {
        const fullName = document.getElementById("auth-fullname").value.trim();
        const confirm = document.getElementById("auth-confirm").value;
        if (!fullName) throw new Error("Full Name is required.");
        if (password !== confirm) throw new Error("Passwords do not match.");

        const { data, error } = await state.supabase.auth.signUp({ email, password });
        if (error) throw error;
        if (!data.user) throw new Error("Registration failed.");

        await state.supabase.from("teacher_profiles").insert({
          id: data.user.id,
          full_name: fullName,
          email,
          status: "pending"
        });

        await state.supabase.from("registration_requests").insert({
          teacher_id: data.user.id,
          full_name: fullName,
          email,
          status: "pending"
        });

        const { data: fnData, error: fnErr } = await state.supabase.functions.invoke("notify-admin-registration", {
          body: { fullName, email, registeredAt: new Date().toISOString() }
        });

        if (fnErr || fnData?.error === "EMAIL_NOT_CONFIGURED") {
          showAuthFeedback("Registration saved as Pending, but administrator notification email could not be sent (email service not configured).", true);
        } else {
          showAuthFeedback("Your registration request has been submitted successfully. Your account is awaiting administrator approval.", false);
        }
        await state.supabase.auth.signOut();
      } else {
        const { error } = await state.supabase.auth.signInWithPassword({ email, password });
        if (error) throw error;
        closeAuthModal();
        await checkSession();
      }
    } catch (err) {
      showAuthFeedback(err.message || "Authentication error.", true);
    } finally {
      btn.disabled = false;
    }
  }

  function showAuthFeedback(msg, isError) {
    const el = document.getElementById("auth-feedback");
    el.textContent = msg;
    el.className = `text-sm p-3 rounded-lg ${isError ? "bg-red-50 text-red-800 border border-red-200" : "bg-emerald-50 text-emerald-800 border border-emerald-200"}`;
    el.classList.remove("hidden");
  }

  async function logout() {
    if (state.supabase) await state.supabase.auth.signOut();
    state.user = null;
    state.profile = null;
    navigate("landing");
  }

  function switchTeacherTab(tabId) {
    document.querySelectorAll(".t-tab").forEach(s => s.classList.add("hidden"));
    document.getElementById(`tab-${tabId}`)?.classList.remove("hidden");
    document.querySelectorAll(".t-nav-btn").forEach(b => {
      b.classList.toggle("bg-white/20", b.dataset.tab === tabId);
    });
    if (tabId === "t-marks") syncMarksDivisionRows();
    if (tabId === "t-preview") renderPaperPreview();
  }

  document.addEventListener("click", (e) => {
    const btn = e.target.closest(".t-nav-btn");
    if (btn) switchTeacherTab(btn.dataset.tab);
  });

  async function loadTeacherData() {
    const uid = state.user.id;
    const [schoolRes, papersRes, bankRes, histRes] = await Promise.all([
      state.supabase.from("school_info").select("*").eq("teacher_id", uid).maybeSingle(),
      state.supabase.from("examination_papers").select("*").eq("teacher_id", uid).order("updated_at", { ascending: false }),
      state.supabase.from("question_bank").select("*").eq("teacher_id", uid).order("created_at", { ascending: false }),
      state.supabase.from("ocr_history").select("*").eq("teacher_id", uid).order("created_at", { ascending: false })
    ]);

    if (schoolRes.data) {
      state.school = schoolRes.data;
      document.getElementById("prof-school-name").value = state.school.school_name || "";
      document.getElementById("prof-campus-name").value = state.school.campus_name || "";
      if (state.school.logo_url) {
        const img = document.getElementById("prof-logo-preview");
        img.src = state.school.logo_url;
        img.classList.remove("hidden");
      }
    }
    document.getElementById("prof-teacher-name").value = state.profile.full_name || "";
    document.getElementById("profile-incomplete-alert").classList.toggle("hidden", Boolean(state.school.school_name));

    state.myPapers = papersRes.data || [];
    state.questionBank = bankRes.data || [];
    const ocrHistory = histRes.data || [];

    document.getElementById("stat-t-papers").textContent = state.myPapers.filter(p => p.status === "final").length;
    document.getElementById("stat-t-drafts").textContent = state.myPapers.filter(p => p.status === "draft").length;
    document.getElementById("stat-t-questions").textContent = state.questionBank.length;
    document.getElementById("stat-t-ocr").textContent = ocrHistory.length;

    renderPapersLists();
    renderQuestionBank();
    renderOCRHistory(ocrHistory);
    switchTeacherTab("t-dashboard");
  }

  async function handleImageFiles(e) {
    const files = Array.from(e.target.files || []);
    const maxBatch = window.APP_CONFIG.MAX_BATCH_IMAGES || 100;
    if (state.imageQueue.length + files.length > maxBatch) {
      return toast(`Maximum ${maxBatch} images allowed per batch.`, "warn");
    }

    for (const file of files) {
      if (!file.type.startsWith("image/")) continue;
      const dataUrl = await optimizeImageFile(file);
      state.imageQueue.push({
        id: crypto.randomUUID(),
        fileName: file.name,
        mimeType: "image/jpeg",
        dataUrl,
        rotation: 0,
        status: "ready",
        error: null,
        rawText: ""
      });
    }
    e.target.value = "";
    renderImageQueue();
  }

  function optimizeImageFile(file, maxDim = 2000) {
    return new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = () => {
        const img = new Image();
        img.onload = () => {
          let { width, height } = img;
          if (width > maxDim || height > maxDim) {
            const ratio = Math.min(maxDim / width, maxDim / height);
            width = Math.round(width * ratio);
            height = Math.round(height * ratio);
          }
          const canvas = document.createElement("canvas");
          canvas.width = width;
          canvas.height = height;
          canvas.getContext("2d").drawImage(img, 0, 0, width, height);
          resolve(canvas.toDataURL("image/jpeg", 0.88));
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
  }

  function rotateQueuedImage(id) {
    const item = state.imageQueue.find(i => i.id === id);
    if (!item) return;
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement("canvas");
      canvas.width = img.height;
      canvas.height = img.width;
      const ctx = canvas.getContext("2d");
      ctx.translate(canvas.width / 2, canvas.height / 2);
      ctx.rotate(Math.PI / 2);
      ctx.drawImage(img, -img.width / 2, -img.height / 2);
      item.dataUrl = canvas.toDataURL("image/jpeg", 0.9);
      renderImageQueue();
    };
    img.src = item.dataUrl;
  }

  function cropQueuedImage(id) {
    const item = state.imageQueue.find(i => i.id === id);
    if (!item) return;
    const pct = prompt("Enter crop margin percentage to trim from all edges (e.g., 5 for 5%):", "5");
    const p = Number(pct);
    if (isNaN(p) || p <= 0 || p >= 40) return;
    const img = new Image();
    img.onload = () => {
      const mx = Math.round(img.width * (p / 100));
      const my = Math.round(img.height * (p / 100));
      const canvas = document.createElement("canvas");
      canvas.width = img.width - mx * 2;
      canvas.height = img.height - my * 2;
      canvas.getContext("2d").drawImage(img, mx, my, canvas.width, canvas.height, 0, 0, canvas.width, canvas.height);
      item.dataUrl = canvas.toDataURL("image/jpeg", 0.9);
      renderImageQueue();
    };
    img.src = item.dataUrl;
  }

  function removeQueuedImage(id) {
    state.imageQueue = state.imageQueue.filter(i => i.id !== id);
    renderImageQueue();
  }

  function moveQueuedImage(index, dir) {
    const target = index + dir;
    if (target < 0 || target >= state.imageQueue.length) return;
    [state.imageQueue[index], state.imageQueue[target]] = [state.imageQueue[target], state.imageQueue[index]];
    renderImageQueue();
  }

  function clearImageQueue() {
    state.imageQueue = [];
    renderImageQueue();
  }

  function renderImageQueue() {
    const container = document.getElementById("ocr-queue-container");
    const grid = document.getElementById("ocr-queue-grid");
    document.getElementById("ocr-queue-count").textContent = state.imageQueue.length;
    container.classList.toggle("hidden", state.imageQueue.length === 0);

    const statusBadges = {
      ready: "bg-slate-100 text-slate-700",
      uploading: "bg-blue-100 text-blue-800",
      processing: "bg-indigo-100 text-indigo-800",
      extracting_text: "bg-purple-100 text-purple-800",
      identifying_questions: "bg-amber-100 text-amber-800",
      completed: "bg-emerald-100 text-emerald-800",
      failed: "bg-red-100 text-red-800"
    };

    grid.innerHTML = state.imageQueue.map((item, idx) => `
      <div class="border rounded-xl p-3 bg-slate-50 flex flex-col gap-2">
        <div class="flex items-center justify-between text-xs">
          <span class="font-semibold truncate max-w-[160px]">${escapeHtml(item.fileName)}</span>
          <span class="px-2 py-0.5 rounded-full font-semibold capitalize ${statusBadges[item.status] || ""}">${item.status.replace("_", " ")}</span>
        </div>
        <img src="${item.dataUrl}" class="h-36 w-full object-contain bg-white border rounded-lg" />
        ${item.error ? `<div class="text-xs text-red-600">${escapeHtml(item.error)}</div>` : ""}
        <div class="flex flex-wrap gap-1.5 text-xs">
          <button onclick="App.rotateQueuedImage('${item.id}')" class="px-2 py-1 bg-white border rounded hover:bg-slate-100">Rotate 90°</button>
          <button onclick="App.cropQueuedImage('${item.id}')" class="px-2 py-1 bg-white border rounded hover:bg-slate-100">Crop</button>
          <button onclick="App.moveQueuedImage(${idx}, -1)" class="px-2 py-1 bg-white border rounded">↑</button>
          <button onclick="App.moveQueuedImage(${idx}, 1)" class="px-2 py-1 bg-white border rounded">↓</button>
          ${item.status === "failed" ? `<button onclick="App.processSingleImage('${item.id}')" class="px-2 py-1 bg-amber-600 text-white rounded">Retry</button>` : ""}
          <button onclick="App.removeQueuedImage('${item.id}')" class="px-2 py-1 text-red-600 hover:underline ml-auto">Delete</button>
        </div>
      </div>
    `).join("");
  }

  async function runBatchOCR() {
    if (!state.isConfigured) {
      return toast("Cloud OCR is not configured. Configure Supabase and GEMINI_API_KEY first.", "error");
    }
    if (!document.getElementById("ocr-external-consent").checked) {
      return toast("Please confirm the external online OCR consent checkbox first.", "warn");
    }
    if (state.imageQueue.length === 0) {
      return toast("Please upload or capture at least one photograph.", "warn");
    }

    for (const item of state.imageQueue) {
      if (item.status !== "completed") {
        await processSingleImage(item.id);
      }
    }
  }

  async function processSingleImage(id) {
    const item = state.imageQueue.find(i => i.id === id);
    if (!item) return;

    try {
      item.status = "uploading";
      item.error = null;
      renderImageQueue();

      const blob = await (await fetch(item.dataUrl)).blob();
      const storagePath = `${state.user.id}/${Date.now()}_${item.fileName.replace(/[^a-zA-Z0-9._-]/g, "_")}`;
      await state.supabase.storage.from("question-images").upload(storagePath, blob, { contentType: item.mimeType });

      const { data: imgRow } = await state.supabase.from("uploaded_images").insert({
        teacher_id: state.user.id,
        file_name: item.fileName,
        storage_path: storagePath,
        mime_type: item.mimeType,
        file_size_bytes: blob.size
      }).select("id").single();

      item.status = "extracting_text";
      renderImageQueue();

      const { data, error } = await state.supabase.functions.invoke("ocr-extract", {
        body: {
          imageBase64: item.dataUrl,
          mimeType: item.mimeType,
          fileName: item.fileName,
          imageId: imgRow?.id || null
        }
      });

      if (error || data?.error) {
        throw new Error(data?.message || data?.error || error?.message || "OCR extraction failed.");
      }

      item.status = "identifying_questions";
      renderImageQueue();

      item.rawText = data.raw_text || "";
      const newQuestions = (data.questions || []).map(q => ({
        ...q,
        sourceImageId: item.id,
        is_selected: false,
        is_approved: false,
        editing: false
      }));

      state.extractedQuestions.push(...newQuestions);
      item.status = "completed";
      renderImageQueue();
      renderOCRResultsWorkspace(item.id);
      toast(`Extracted ${newQuestions.length} individual question(s) from ${item.fileName}.`, "success");
    } catch (err) {
      item.status = "failed";
      item.error = err.message;
      renderImageQueue();
      toast(`OCR failed for ${item.fileName}: ${err.message}`, "error");
    }
  }

  function renderOCRResultsWorkspace(focusImageId) {
    const ws = document.getElementById("ocr-results-workspace");
    ws.classList.toggle("hidden", state.extractedQuestions.length === 0);

    const select = document.getElementById("ocr-preview-image-select");
    select.innerHTML = state.imageQueue.map(i => `<option value="${i.id}">${escapeHtml(i.fileName)}</option>`).join("");
    if (focusImageId) select.value = focusImageId;
    selectReferenceImage(select.value || state.imageQueue[0]?.id);

    renderExtractedCards();
  }

  function selectReferenceImage(id) {
    const item = state.imageQueue.find(i => i.id === id);
    if (!item) return;
    document.getElementById("ocr-reference-img").src = item.dataUrl;
    document.getElementById("ocr-raw-text-box").textContent = item.rawText || "No raw OCR text returned.";
  }

  function highlightUncertain(text, spans = []) {
    let html = escapeHtml(text);
    (spans || []).forEach(s => {
      if (!s) return;
      const safe = escapeHtml(s);
      html = html.split(safe).join(`<span class="ocr-uncertain" title="Uncertain OCR — please verify">${safe}</span>`);
    });
    return html;
  }

  function renderExtractedCards() {
    const total = state.extractedQuestions.length;
    const selectedCount = state.extractedQuestions.filter(q => q.is_selected).length;
    document.getElementById("ocr-detected-count").textContent = total;
    document.getElementById("ocr-selected-summary").textContent = `${selectedCount} of ${total} Questions Selected`;

    const list = document.getElementById("extracted-questions-list");
    list.innerHTML = state.extractedQuestions.map((q, idx) => {
      const rtlClass = q.language === "Urdu" ? "font-urdu" : q.language === "Arabic" ? "font-arabic" : "";
      const dirAttr = q.is_rtl ? 'dir="rtl"' : 'dir="ltr"';
      const hasOptions = Array.isArray(q.options) && q.options.length > 0;

      return `
        <div class="bg-white border-2 ${q.is_selected ? "border-theme-primary shadow-md" : "border-slate-200"} rounded-xl p-4 space-y-3">
          <div class="flex flex-wrap items-center justify-between gap-2 border-b pb-2.5">
            <label class="flex items-center gap-2.5 cursor-pointer">
              <input type="checkbox" ${q.is_selected ? "checked" : ""} onchange="App.toggleQuestionSelection(${idx}, this.checked)" class="w-4 h-4 rounded" />
              <span class="font-bold text-slate-900">Q${escapeHtml(q.question_number)} — ${escapeHtml(q.question_type)}</span>
              <span class="text-xs px-2 py-0.5 rounded bg-slate-100 text-slate-600">${escapeHtml(q.language)}</span>
              ${q.confidence_score ? `<span class="text-xs px-2 py-0.5 rounded ${q.confidence_score < 80 ? "bg-amber-100 text-amber-800" : "bg-emerald-50 text-emerald-700"}">${q.confidence_score}% conf.</span>` : ""}
              ${q.suggested_marks ? `<span class="text-xs px-2 py-0.5 rounded bg-blue-50 text-blue-700">Printed marks: ${q.suggested_marks} (unconfirmed)</span>` : ""}
            </label>
            <div class="flex flex-wrap gap-1.5 text-xs">
              <button onclick="App.toggleEditExtracted(${idx})" class="px-2.5 py-1 bg-slate-100 hover:bg-slate-200 rounded font-medium">${q.editing ? "Done" : "Edit"}</button>
              <button onclick="App.duplicateExtracted(${idx})" class="px-2.5 py-1 bg-slate-100 hover:bg-slate-200 rounded">Duplicate</button>
              <button onclick="App.moveExtracted(${idx}, -1)" class="px-2 py-1 bg-slate-100 rounded">↑</button>
              <button onclick="App.moveExtracted(${idx}, 1)" class="px-2 py-1 bg-slate-100 rounded">↓</button>
              <button onclick="App.deleteExtracted(${idx})" class="px-2.5 py-1 text-red-600 hover:bg-red-50 rounded">Delete</button>
            </div>
          </div>

          ${q.editing ? `
            <div class="space-y-2.5 text-sm">
              <div class="grid grid-cols-3 gap-2">
                <input value="${escapeHtml(q.question_number)}" onchange="App.updateExtractedField(${idx}, 'question_number', this.value)" class="border rounded px-2 py-1" placeholder="Q#" />
                <select onchange="App.updateExtractedField(${idx}, 'question_type', this.value)" class="border rounded px-2 py-1">
                  ${QUESTION_TYPES.map(t => `<option ${q.question_type === t ? "selected" : ""}>${t}</option>`).join("")}
                </select>
                <select onchange="App.updateExtractedField(${idx}, 'language', this.value)" class="border rounded px-2 py-1">
                  ${["English", "Urdu", "Arabic", "Mathematics", "Mixed"].map(l => `<option ${q.language === l ? "selected" : ""}>${l}</option>`).join("")}
                </select>
              </div>
              <textarea ${dirAttr} rows="3" onchange="App.updateExtractedField(${idx}, 'question_text', this.value)" class="w-full border rounded-lg p-2 ${rtlClass}">${escapeHtml(q.question_text)}</textarea>
              ${hasOptions ? `
                <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  ${q.options.map((opt, oIdx) => `
                    <div class="flex items-center gap-1.5">
                      <span class="font-bold">${escapeHtml(opt.option_label)})</span>
                      <input ${dirAttr} value="${escapeHtml(opt.option_text)}" onchange="App.updateExtractedOption(${idx}, ${oIdx}, this.value)" class="flex-1 border rounded px-2 py-1 ${rtlClass}" />
                    </div>
                  `).join("")}
                </div>
              ` : ""}
            </div>
          ` : `
            <div ${dirAttr} class="text-slate-900 ${rtlClass}">${highlightUncertain(q.question_text, q.uncertain_spans)}</div>
            ${hasOptions ? `
              <div ${dirAttr} class="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1 text-sm ${rtlClass}">
                ${q.options.map(opt => `
                  <div class="p-2 rounded border ${opt.is_uncertain ? "border-amber-400 bg-amber-50" : "border-slate-200 bg-slate-50"}">
                    <strong>(${escapeHtml(opt.option_label)})</strong> ${escapeHtml(opt.option_text)}
                  </div>
                `).join("")}
              </div>
            ` : ""}
          `}
        </div>
      `;
    }).join("");

    typesetMath();
  }

  function toggleQuestionSelection(idx, checked) {
    state.extractedQuestions[idx].is_selected = checked;
    state.extractedQuestions[idx].is_approved = checked;
    renderExtractedCards();
  }

  function selectAllExtracted(val) {
    state.extractedQuestions.forEach(q => { q.is_selected = val; q.is_approved = val; });
    renderExtractedCards();
  }

  function toggleEditExtracted(idx) {
    state.extractedQuestions[idx].editing = !state.extractedQuestions[idx].editing;
    renderExtractedCards();
  }

  function updateExtractedField(idx, field, val) {
    state.extractedQuestions[idx][field] = val;
    if (field === "language") {
      state.extractedQuestions[idx].is_rtl = (val === "Urdu" || val === "Arabic");
    }
  }

  function updateExtractedOption(idx, oIdx, val) {
    state.extractedQuestions[idx].options[oIdx].option_text = val;
  }

  function duplicateExtracted(idx) {
    const clone = JSON.parse(JSON.stringify(state.extractedQuestions[idx]));
    clone.id = crypto.randomUUID();
    clone.is_selected = false;
    state.extractedQuestions.splice(idx + 1, 0, clone);
    renderExtractedCards();
  }

  function moveExtracted(idx, dir) {
    const t = idx + dir;
    if (t < 0 || t >= state.extractedQuestions.length) return;
    [state.extractedQuestions[idx], state.extractedQuestions[t]] = [state.extractedQuestions[t], state.extractedQuestions[idx]];
    renderExtractedCards();
  }

  function deleteExtracted(idx) {
    state.extractedQuestions.splice(idx, 1);
    renderExtractedCards();
  }

  function addSelectedQuestionsToPaper() {
    const chosen = state.extractedQuestions.filter(q => q.is_selected);
    if (chosen.length === 0) return toast("Select at least one question checkbox first.", "warn");

    chosen.forEach(q => {
      state.paperQuestions.push({
        id: crypto.randomUUID(),
        question_number: String(state.paperQuestions.length + 1),
        question_type: q.question_type,
        language: q.language,
        is_rtl: q.is_rtl,
        question_text: q.question_text,
        options: JSON.parse(JSON.stringify(q.options || [])),
        marks: 0,
        answer_lines: 0
      });
    });

    renderPaperQuestionsList();
    toast(`${chosen.length} selected question(s) added to your paper.`, "success");
    switchTeacherTab("t-create-paper");
  }

  async function saveUnselectedToBank() {
    const unselected = state.extractedQuestions.filter(q => !q.is_selected);
    if (unselected.length === 0) return toast("No unselected questions to save.", "info");
    if (!state.isConfigured) return toast("Configure Supabase to save to Question Bank.", "warn");

    const rows = unselected.map(q => ({
      teacher_id: state.user.id,
      subject: document.getElementById("paper-subject").value,
      question_type: q.question_type,
      language: q.language,
      is_rtl: q.is_rtl,
      question_text: q.question_text,
      options: q.options || []
    }));

    const { error } = await state.supabase.from("question_bank").insert(rows);
    if (error) return toast(error.message, "error");
    toast(`${rows.length} unselected question(s) saved to your Private Question Bank.`, "success");
    await loadTeacherData();
  }

  function toggleCustomSubject() {
    const isOther = document.getElementById("paper-subject").value === "Other";
    document.getElementById("paper-custom-subject").classList.toggle("hidden", !isOther);
  }

  function openManualQuestionModal() {
    document.getElementById("manual-q-modal").classList.remove("hidden");
  }

  function saveManualQuestion() {
    const type = document.getElementById("mq-type").value;
    const lang = document.getElementById("mq-lang").value;
    const text = document.getElementById("mq-text").value.trim();
    if (!text) return toast("Enter question text.", "warn");

    const options = [];
    ["A", "B", "C", "D"].forEach(l => {
      const val = document.getElementById(`mq-opt-${l.toLowerCase()}`).value.trim();
      if (val) options.push({ option_label: l, option_text: val });
    });

    state.paperQuestions.push({
      id: crypto.randomUUID(),
      question_number: String(state.paperQuestions.length + 1),
      question_type: type,
      language: lang,
      is_rtl: lang === "Urdu" || lang === "Arabic",
      question_text: text,
      options,
      marks: 0,
      answer_lines: 0
    });

    document.getElementById("manual-q-modal").classList.add("hidden");
    document.getElementById("mq-text").value = "";
    renderPaperQuestionsList();
    toast("Manual question added to paper.", "success");
  }

  function renderPaperQuestionsList() {
    document.getElementById("paper-q-count").textContent = state.paperQuestions.length;
    const container = document.getElementById("paper-questions-list");
    if (state.paperQuestions.length === 0) {
      container.innerHTML = "No approved questions added yet.";
      return;
    }
    container.innerHTML = state.paperQuestions.map((q, idx) => `
      <div class="p-3 border rounded-lg flex items-start justify-between gap-3 bg-slate-50">
        <div class="${q.is_rtl ? "font-urdu" : ""}" dir="${q.is_rtl ? "rtl" : "ltr"}">
          <div class="text-xs font-bold text-theme-primary">${escapeHtml(q.question_type)} (#${idx + 1})</div>
          <div class="text-slate-900 mt-1">${escapeHtml(q.question_text)}</div>
        </div>
        <div class="flex gap-1.5 text-xs shrink-0">
          <button onclick="App.movePaperQ(${idx}, -1)" class="px-2 py-1 border bg-white rounded">↑</button>
          <button onclick="App.movePaperQ(${idx}, 1)" class="px-2 py-1 border bg-white rounded">↓</button>
          <button onclick="App.removePaperQ(${idx})" class="px-2 py-1 text-red-600">Remove</button>
        </div>
      </div>
    `).join("");
    typesetMath();
  }

  function movePaperQ(idx, dir) {
    const t = idx + dir;
    if (t < 0 || t >= state.paperQuestions.length) return;
    [state.paperQuestions[idx], state.paperQuestions[t]] = [state.paperQuestions[t], state.paperQuestions[idx]];
    renderPaperQuestionsList();
  }

  function removePaperQ(idx) {
    state.paperQuestions.splice(idx, 1);
    renderPaperQuestionsList();
  }

  function syncMarksDivisionRows() {
    const typesPresent = [...new Set(state.paperQuestions.map(q => q.question_type))];
    const existingMap = new Map(state.marksDivision.map(m => [m.section_label, m]));

    state.marksDivision = typesPresent.map(t => existingMap.get(t) || {
      section_label: t,
      questions_printed: 0,
      must_attempt: 0,
      marks_each: 0,
      answer_lines: 0,
      choice_instructions: ""
    });

    const tbody = document.getElementById("marks-division-tbody");
    tbody.innerHTML = state.marksDivision.map((row, idx) => `
      <tr>
        <td class="p-3 font-semibold">${escapeHtml(row.section_label)}</td>
        <td class="p-3"><input type="number" min="0" value="${row.questions_printed}" onchange="App.updateMarksRow(${idx}, 'questions_printed', this.value)" class="w-20 border rounded px-2 py-1" /></td>
        <td class="p-3"><input type="number" min="0" value="${row.must_attempt}" onchange="App.updateMarksRow(${idx}, 'must_attempt', this.value)" class="w-20 border rounded px-2 py-1" /></td>
        <td class="p-3"><input type="number" min="0" step="0.5" value="${row.marks_each}" onchange="App.updateMarksRow(${idx}, 'marks_each', this.value)" class="w-20 border rounded px-2 py-1" /></td>
        <td class="p-3"><input type="number" min="0" value="${row.answer_lines}" onchange="App.updateMarksRow(${idx}, 'answer_lines', this.value)" class="w-20 border rounded px-2 py-1" /></td>
        <td class="p-3"><input type="text" value="${escapeHtml(row.choice_instructions)}" onchange="App.updateMarksRow(${idx}, 'choice_instructions', this.value)" placeholder="e.g., Attempt any 5" class="w-full border rounded px-2 py-1" /></td>
        <td class="p-3 font-bold">${row.must_attempt * row.marks_each}</td>
      </tr>
    `).join("");

    const total = state.marksDivision.reduce((sum, r) => sum + (r.must_attempt * r.marks_each), 0);
    document.getElementById("marks-grand-total").textContent = total;
    document.getElementById("paper-total-marks").value = total;
  }

  function updateMarksRow(idx, field, val) {
    state.marksDivision[idx][field] = field === "choice_instructions" ? val : Number(val || 0);
    syncMarksDivisionRows();
  }

  function validateAndOpenPreview() {
    for (const r of state.marksDivision) {
      if (r.must_attempt > r.questions_printed && r.questions_printed > 0) {
        return toast(`In "${r.section_label}", Must Attempt cannot exceed Questions Printed.`, "error");
      }
    }
    switchTeacherTab("t-preview");
  }

  function getPaperMeta() {
    const subjSel = document.getElementById("paper-subject").value;
    return {
      subject: subjSel === "Other" ? (document.getElementById("paper-custom-subject").value || "Custom") : subjSel,
      grade: document.getElementById("paper-grade").value || "—",
      examName: document.getElementById("paper-exam-name").value || "Examination Paper",
      language: document.getElementById("paper-language").value,
      date: document.getElementById("paper-date").value || "",
      year: document.getElementById("paper-year").value || "",
      time: document.getElementById("paper-time").value || "—",
      totalMarks: document.getElementById("paper-total-marks").value || "0",
      instructions: document.getElementById("paper-instructions").value || ""
    };
  }

  function renderPaperPreview() {
    const meta = getPaperMeta();
    const root = document.getElementById("printable-paper-root");
    const isUrduPaper = meta.language === "Urdu";
    const isArabicPaper = meta.language === "Arabic";
    const baseFont = isUrduPaper ? "font-urdu" : isArabicPaper ? "font-arabic" : "font-english-paper";

    const grouped = {};
    state.paperQuestions.forEach(q => {
      if (!grouped[q.question_type]) grouped[q.question_type] = [];
      grouped[q.question_type].push(q);
    });

    const sectionsHtml = Object.entries(grouped).map(([type, questions], sIdx) => {
      const mRow = state.marksDivision.find(m => m.section_label === type) || { must_attempt: 0, marks_each: 0, answer_lines: 0, choice_instructions: "" };
      const secTotal = mRow.must_attempt * mRow.marks_each;
      const isObjective = type === "MCQs" || type === "True or False" || type === "Fill in the Blanks";

      return `
        <div class="mt-5">
          <div class="flex justify-between items-baseline border-b border-black pb-1 mb-2.5 font-bold text-sm">
            <span>Section ${String.fromCharCode(65 + sIdx)} — ${isObjective ? "Objective" : "Subjective"}: ${escapeHtml(type)}</span>
            <span>${mRow.choice_instructions ? escapeHtml(mRow.choice_instructions) + " | " : ""}Marks: ${secTotal}</span>
          </div>
          <div class="space-y-3">
            ${questions.map((q, qIdx) => {
              const qFont = q.language === "Urdu" ? "font-urdu" : q.language === "Arabic" ? "font-arabic" : "font-english-paper";
              const dir = q.is_rtl ? "rtl" : "ltr";
              const linesHtml = Array.from({ length: mRow.answer_lines || 0 }).map(() => `<div class="a4-answer-line"></div>`).join("");
              return `
                <div dir="${dir}" class="${qFont} text-[13.5px]">
                  <div><strong>${qIdx + 1}.</strong> ${escapeHtml(q.question_text)}</div>
                  ${q.options?.length ? `
                    <div class="grid grid-cols-2 gap-x-6 gap-y-1 mt-1.5 pl-4 text-[13px]">
                      ${q.options.map(o => `<div>(${escapeHtml(o.option_label)}) ${escapeHtml(o.option_text)}</div>`).join("")}
                    </div>
                  ` : ""}
                  ${linesHtml}
                </div>
              `;
            }).join("")}
          </div>
        </div>
      `;
    }).join("");

    const showKey = document.getElementById("toggle-answer-key").checked;
    const answerKeyHtml = showKey ? `
      <div class="paper-page-break mt-8 pt-6 border-t-2 border-black">
        <h3 class="font-bold text-center text-base uppercase">Separate Answer Key (Teacher Copy)</h3>
        <div class="mt-3 text-sm space-y-1">
          ${state.paperQuestions.map((q, i) => `<div><strong>Q${i + 1}:</strong> ${escapeHtml(q.correct_answer || "Not specified")}</div>`).join("")}
        </div>
      </div>
    ` : "";

    root.className = `a4-paper ${baseFont}`;
    root.innerHTML = `
      <div class="a4-header-grid">
        <div>
          ${state.school.logo_url ? `<img src="${state.school.logo_url}" crossorigin="anonymous" class="w-16 h-16 object-contain" />` : `<div class="w-16 h-16 border border-black flex items-center justify-center text-[10px]">LOGO</div>`}
        </div>
        <div class="text-center">
          <div class="text-xl font-bold uppercase tracking-wide">${escapeHtml(state.school.school_name || "School / Academy Name")}</div>
          ${state.school.campus_name ? `<div class="text-xs font-semibold">${escapeHtml(state.school.campus_name)}</div>` : ""}
          <div class="text-sm font-bold mt-1">${escapeHtml(meta.examName)} ${meta.year ? `(${escapeHtml(meta.year)})` : ""}</div>
        </div>
      </div>

      <div class="grid grid-cols-3 gap-2 text-xs border-b border-black pb-2 mb-2">
        <div><strong>Subject:</strong> ${escapeHtml(meta.subject)}</div>
        <div><strong>Class:</strong> ${escapeHtml(meta.grade)}</div>
        <div><strong>Date:</strong> ${escapeHtml(meta.date || "__________")}</div>
        <div><strong>Time Allowed:</strong> ${escapeHtml(meta.time)}</div>
        <div><strong>Total Marks:</strong> ${escapeHtml(meta.totalMarks)}</div>
        <div><strong>Teacher:</strong> ${escapeHtml(state.profile?.full_name || "__________")}</div>
      </div>

      <div class="grid grid-cols-2 gap-4 text-xs border-b border-black pb-2 mb-3">
        <div><strong>Student Name:</strong> __________________________________</div>
        <div><strong>Roll Number:</strong> _______________________</div>
      </div>

      ${meta.instructions ? `<div class="text-xs italic mb-3"><strong>General Instructions:</strong> ${escapeHtml(meta.instructions)}</div>` : ""}

      ${sectionsHtml || `<p class="text-center text-sm py-10">No questions added to this paper yet.</p>`}
      ${answerKeyHtml}

      <div class="mt-10 pt-2 border-t border-black text-center text-[11px]">Page 1</div>
    `;

    typesetMath();
  }

  function exportPDF() {
    renderPaperPreview();
    const meta = getPaperMeta();
    const el = document.getElementById("printable-paper-root");
    const opt = {
      margin: 0,
      filename: `${meta.subject}_${meta.grade}_Paper.pdf`.replace(/\s+/g, "_"),
      image: { type: "jpeg", quality: 0.98 },
      html2canvas: { scale: 2, useCORS: true },
      jsPDF: { unit: "mm", format: "a4", orientation: "portrait" }
    };
    window.html2pdf().set(opt).from(el).save();
  }

  async function exportDOCX() {
    if (!window.docx) return toast("DOCX library failed to load.", "error");
    const { Document, Packer, Paragraph, TextRun, AlignmentType } = window.docx;
    const meta = getPaperMeta();

    const children = [
      new Paragraph({
        alignment: AlignmentType.CENTER,
        children: [new TextRun({ text: state.school.school_name || "School / Academy Name", bold: true, size: 32 })]
      }),
      new Paragraph({
        alignment: AlignmentType.CENTER,
        children: [new TextRun({ text: `${meta.examName} — ${meta.subject} (${meta.grade})`, bold: true, size: 24 })]
      }),
      new Paragraph({
        alignment: AlignmentType.CENTER,
        children: [new TextRun({ text: `Time Allowed: ${meta.time}   |   Total Marks: ${meta.totalMarks}`, size: 20 })]
      }),
      new Paragraph({
        children: [new TextRun({ text: "Student Name: _________________________    Roll No: _______________", size: 20 })]
      }),
      new Paragraph({ text: "" })
    ];

    state.paperQuestions.forEach((q, idx) => {
      children.push(
        new Paragraph({
          bidirectional: q.is_rtl,
          alignment: q.is_rtl ? AlignmentType.RIGHT : AlignmentType.LEFT,
          children: [new TextRun({ text: `${idx + 1}. ${q.question_text}`, size: 22, rightToLeft: q.is_rtl })]
        })
      );
      if (q.options?.length) {
        const optLine = q.options.map(o => `(${o.option_label}) ${o.option_text}`).join("     ");
        children.push(
          new Paragraph({
            bidirectional: q.is_rtl,
            alignment: q.is_rtl ? AlignmentType.RIGHT : AlignmentType.LEFT,
            children: [new TextRun({ text: optLine, size: 20, rightToLeft: q.is_rtl })]
          })
        );
      }
    });

    const doc = new Document({ sections: [{ properties: {}, children }] });
    const blob = await Packer.toBlob(doc);
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${meta.subject}_${meta.grade}_Paper.docx`.replace(/\s+/g, "_");
    a.click();
    URL.revokeObjectURL(url);
  }

  async function savePaper(status) {
    if (!state.isConfigured) return toast("Configure Supabase to save papers online.", "warn");
    const meta = getPaperMeta();
    const { data: paper, error } = await state.supabase.from("examination_papers").insert({
      teacher_id: state.user.id,
      status,
      subject: meta.subject,
      grade_class: meta.grade,
      exam_name: meta.examName,
      paper_language: meta.language,
      exam_date: meta.date || null,
      academic_year: meta.year,
      time_allowed: meta.time,
      total_marks: Number(meta.totalMarks || 0),
      general_instructions: meta.instructions
    }).select("id").single();

    if (error) return toast(error.message, "error");

    if (state.paperQuestions.length > 0) {
      await state.supabase.from("paper_questions").insert(
        state.paperQuestions.map((q, idx) => ({
          paper_id: paper.id,
          teacher_id: state.user.id,
          question_number: String(idx + 1),
          question_type: q.question_type,
          language: q.language,
          is_rtl: q.is_rtl,
          question_text: q.question_text,
          options: q.options || [],
          marks: q.marks || 0,
          answer_lines: q.answer_lines || 0,
          display_order: idx
        }))
      );
    }

    toast(status === "draft" ? "Draft saved to cloud." : "Final paper saved to cloud.", "success");
    await loadTeacherData();
  }

  function renderPapersLists() {
    const renderCards = (items) => items.length === 0 ? `<p class="text-sm text-slate-500">None found.</p>` : items.map(p => `
      <div class="bg-white border rounded-xl p-4 flex items-center justify-between">
        <div>
          <div class="font-bold text-slate-900">${escapeHtml(p.exam_name)} — ${escapeHtml(p.subject)}</div>
          <div class="text-xs text-slate-500">${escapeHtml(p.grade_class)} • Total Marks: ${p.total_marks} • ${new Date(p.updated_at).toLocaleDateString()}</div>
        </div>
        <span class="text-xs px-2 py-1 rounded bg-slate-100 uppercase font-semibold">${p.status}</span>
      </div>
    `).join("");

    document.getElementById("my-papers-list").innerHTML = renderCards(state.myPapers.filter(p => p.status === "final"));
    document.getElementById("saved-drafts-list").innerHTML = renderCards(state.myPapers.filter(p => p.status === "draft"));
  }

  function renderQuestionBank() {
    const q = (document.getElementById("bank-search")?.value || "").toLowerCase();
    const filtered = state.questionBank.filter(item => item.question_text.toLowerCase().includes(q) || item.question_type.toLowerCase().includes(q));
    document.getElementById("question-bank-list").innerHTML = filtered.length === 0
      ? `<p class="text-sm text-slate-500">Your private question bank is empty.</p>`
      : filtered.map((item, i) => `
        <div class="bg-white border rounded-xl p-4 flex items-start justify-between gap-3">
          <div class="${item.is_rtl ? "font-urdu" : ""}" dir="${item.is_rtl ? "rtl" : "ltr"}">
            <span class="text-xs font-bold text-theme-primary">${escapeHtml(item.question_type)}</span>
            <p class="text-sm mt-1">${escapeHtml(item.question_text)}</p>
          </div>
          <button onclick="App.addBankQuestionToPaper(${i})" class="shrink-0 px-3 py-1.5 text-xs font-semibold bg-theme-primary text-white rounded-lg">+ Add to Paper</button>
        </div>
      `).join("");
  }

  function addBankQuestionToPaper(idx) {
    const item = state.questionBank[idx];
    if (!item) return;
    state.paperQuestions.push({
      id: crypto.randomUUID(),
      question_number: String(state.paperQuestions.length + 1),
      question_type: item.question_type,
      language: item.language,
      is_rtl: item.is_rtl,
      question_text: item.question_text,
      options: item.options || [],
      marks: 0,
      answer_lines: 0
    });
    renderPaperQuestionsList();
    toast("Added from Question Bank to active paper.", "success");
  }

  function renderOCRHistory(rows) {
    document.getElementById("ocr-history-tbody").innerHTML = rows.map(r => `
      <tr>
        <td class="p-3">${new Date(r.created_at).toLocaleString()}</td>
        <td class="p-3">${escapeHtml(r.image_name)}</td>
        <td class="p-3 font-bold">${r.questions_detected}</td>
        <td class="p-3 text-xs">${escapeHtml(r.provider_used)}</td>
        <td class="p-3 capitalize">${escapeHtml(r.status)}</td>
      </tr>
    `).join("") || `<tr><td colspan="5" class="p-4 text-center text-slate-500">No OCR operations yet.</td></tr>`;
  }

  function handleLogoSelection(e) {
    const file = e.target.files[0];
    if (!file) return;
    state.pendingLogoFile = file;
    const reader = new FileReader();
    reader.onload = () => {
      const img = document.getElementById("prof-logo-preview");
      img.src = reader.result;
      img.classList.remove("hidden");
    };
    reader.readAsDataURL(file);
  }

  async function removeSchoolLogo() {
    state.pendingLogoFile = null;
    state.school.logo_url = "";
    document.getElementById("prof-logo-preview").classList.add("hidden");
    if (state.isConfigured && state.user) {
      await state.supabase.from("school_info").update({ logo_url: null }).eq("teacher_id", state.user.id);
    }
    toast("School logo removed.", "info");
  }

  async function saveProfile(e) {
    e.preventDefault();
    if (!state.isConfigured) return toast("Configure Supabase first.", "warn");

    const fullName = document.getElementById("prof-teacher-name").value.trim();
    const schoolName = document.getElementById("prof-school-name").value.trim();
    const campusName = document.getElementById("prof-campus-name").value.trim();
    let logoUrl = state.school.logo_url || null;

    if (state.pendingLogoFile) {
      const path = `${state.user.id}/logo_${Date.now()}.png`;
      await state.supabase.storage.from("school-logos").upload(path, state.pendingLogoFile, { upsert: true });
      const { data } = state.supabase.storage.from("school-logos").getPublicUrl(path);
      logoUrl = data.publicUrl;
      state.pendingLogoFile = null;
    }

    await state.supabase.from("teacher_profiles").update({ full_name: fullName, profile_completed: true }).eq("id", state.user.id);
    await state.supabase.from("school_info").upsert({
      teacher_id: state.user.id,
      school_name: schoolName,
      campus_name: campusName,
      logo_url: logoUrl
    }, { onConflict: "teacher_id" });

    state.profile.full_name = fullName;
    state.school = { school_name: schoolName, campus_name: campusName, logo_url: logoUrl };
    document.getElementById("profile-incomplete-alert").classList.add("hidden");
    toast("Teacher profile and school branding saved.", "success");
  }

  async function loadAdminDashboard() {
    const [teachersRes, papersRes, ocrRes, imgRes] = await Promise.all([
      state.supabase.from("teacher_profiles").select("*").order("created_at", { ascending: false }),
      state.supabase.from("examination_papers").select("id", { count: "exact", head: true }),
      state.supabase.from("ocr_jobs").select("id", { count: "exact", head: true }),
      state.supabase.from("uploaded_images").select("id", { count: "exact", head: true })
    ]);

    const teachers = teachersRes.data || [];
    document.getElementById("adm-total-teachers").textContent = teachers.length;
    document.getElementById("adm-active-teachers").textContent = teachers.filter(t => t.status === "active").length;
    document.getElementById("adm-pending-teachers").textContent = teachers.filter(t => t.status === "pending").length;
    document.getElementById("adm-suspended-teachers").textContent = teachers.filter(t => t.status === "suspended").length;
    document.getElementById("adm-total-papers").textContent = papersRes.count || 0;
    document.getElementById("adm-total-ocr").textContent = ocrRes.count || 0;
    document.getElementById("adm-total-images").textContent = imgRes.count || 0;

    document.getElementById("admin-teachers-tbody").innerHTML = teachers.map(t => `
      <tr>
        <td class="p-3 font-semibold">${escapeHtml(t.full_name)}</td>
        <td class="p-3">${escapeHtml(t.email)}</td>
        <td class="p-3"><span class="px-2 py-0.5 rounded-full text-xs font-bold uppercase bg-slate-100">${t.status}</span></td>
        <td class="p-3 text-xs">${new Date(t.created_at).toLocaleDateString()}</td>
        <td class="p-3 flex flex-wrap gap-1.5 text-xs">
          ${t.status === "pending" ? `<button onclick="App.adminAction('${t.id}','approve')" class="px-2.5 py-1 bg-emerald-600 text-white rounded">Approve</button>` : ""}
          ${t.status === "pending" ? `<button onclick="App.adminAction('${t.id}','reject')" class="px-2.5 py-1 bg-red-600 text-white rounded">Reject</button>` : ""}
          ${t.status === "active" ? `<button onclick="App.adminAction('${t.id}','suspend')" class="px-2.5 py-1 bg-amber-600 text-white rounded">Suspend</button>` : ""}
          ${t.status === "suspended" ? `<button onclick="App.adminAction('${t.id}','reactivate')" class="px-2.5 py-1 bg-blue-600 text-white rounded">Reactivate</button>` : ""}
          <button onclick="App.adminAction('${t.id}','resend_activation')" class="px-2.5 py-1 bg-slate-200 rounded">Resend Email</button>
        </td>
      </tr>
    `).join("");
  }

  async function adminAction(teacherId, action) {
    const { data, error } = await state.supabase.functions.invoke("admin-manage-teacher", {
      body: { teacherId, action }
    });
    if (error || data?.error) return toast(data?.error || error?.message, "error");
    if (data?.warning) toast(data.warning, "warn");
    else toast(`Action "${action}" completed successfully.`, "success");
    await loadAdminDashboard();
  }

  function renderThemeSelectors() {
    const grid = document.getElementById("theme-selector-grid");
    grid.innerHTML = THEMES.map(t => `
      <button onclick="App.applyTheme('${t.id}', true)" class="p-3 rounded-xl border bg-white hover:shadow flex items-center gap-2 text-xs font-semibold">
        <span class="w-4 h-4 rounded-full" style="background:${t.hex}"></span> ${t.name}
      </button>
    `).join("");

    const admSel = document.getElementById("admin-default-theme");
    admSel.innerHTML = THEMES.map(t => `<option value="${t.id}">${t.name}</option>`).join("");
  }

  async function applyTheme(themeId, persist = false) {
    THEMES.forEach(t => document.body.classList.remove(t.id));
    document.body.classList.add(themeId);
    if (persist && state.isConfigured && state.user) {
      await state.supabase.from("teacher_profiles").update({ preferred_theme: themeId }).eq("id", state.user.id);
      toast("Portal theme updated.", "success");
    }
  }

  async function saveAdminDefaultTheme() {
    const themeId = document.getElementById("admin-default-theme").value;
    await state.supabase.from("app_settings").upsert({ key: "default_theme", value: themeId });
    applyTheme(themeId);
    toast("Default portal theme saved.", "success");
  }

  function toggleViewport() {
    const isPhone = document.body.classList.toggle("viewport-phone");
    document.getElementById("viewport-label").textContent = isPhone ? "Desktop View" : "Phone View";
  }

  window.App = {
    navigate, openAuthModal, closeAuthModal, handleAuthSubmit, logout,
    switchTeacherTab, rotateQueuedImage, cropQueuedImage, removeQueuedImage,
    moveQueuedImage, clearImageQueue, runBatchOCR, processSingleImage,
    selectReferenceImage, toggleQuestionSelection, selectAllExtracted,
    toggleEditExtracted, updateExtractedField, updateExtractedOption,
    duplicateExtracted, moveExtracted, deleteExtracted,
    addSelectedQuestionsToPaper, saveUnselectedToBank, toggleCustomSubject,
    openManualQuestionModal, saveManualQuestion, movePaperQ, removePaperQ,
    updateMarksRow, validateAndOpenPreview, renderPaperPreview,
    exportPDF, exportDOCX, savePaper, addBankQuestionToPaper,
    handleLogoSelection, removeSchoolLogo, saveProfile,
    loadAdminDashboard, adminAction, applyTheme, saveAdminDefaultTheme,
    toggleViewport, renderQuestionBank
  };

  document.addEventListener("DOMContentLoaded", init);
})();