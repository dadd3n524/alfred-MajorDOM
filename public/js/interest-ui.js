(function () {
  let currentStatus = "active";

  function formatDate(iso) {
    if (!iso) return "";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleString("fr-CA", {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  }

  function renderSnapshot(data) {
    const countsEl = document.getElementById("interest-counts");
    const listEl = document.getElementById("interest-list");
    if (!countsEl || !listEl) return;

    const counts = (data && data.counts) || {
      total: 0,
      awaiting_info: 0,
      pending: 0,
      fired: 0,
    };
    const awaiting = counts.awaiting_info || 0;
    countsEl.textContent = `À préciser : ${awaiting} · Armés : ${counts.pending} · Déclenchés : ${counts.fired} · Total : ${counts.total}`;

    listEl.innerHTML = "";
    const items = Array.isArray(data && data.items) ? data.items : [];

    if (items.length === 0) {
      const li = document.createElement("li");
      li.textContent =
        currentStatus === "active" || currentStatus === "pending"
          ? "Aucun événement en attente."
          : "Aucun événement déclenché.";
      listEl.appendChild(li);
      return;
    }

    for (const item of items) {
      const li = document.createElement("li");
      li.style.marginBottom = "8px";

      let when = "";
      if (item.status === "awaiting_info") {
        const hz = item.horizonText ? ` · horizon : ${item.horizonText}` : "";
        when = `À préciser · rappel non armé${hz}`;
      } else if (item.status === "fired") {
        when = `Déclenché : ${formatDate(item.firedAt || item.triggerAt)}`;
      } else if (item.status === "dismissed") {
        when = `Annulé : ${formatDate(item.closedAt || item.updatedAt)}`;
      } else if (item.status === "resolved") {
        when = `Résolu : ${formatDate(item.closedAt || item.updatedAt)}`;
      } else {
        when = `Rappel armé : ${formatDate(item.triggerAt)}`;
      }

      const mainLine = document.createElement("div");
      mainLine.textContent = `${item.summary || "(sans résumé)"} — ${when}`;
      li.appendChild(mainLine);

      if (item.status === "awaiting_info" && Array.isArray(item.missingFields) && item.missingFields.length > 0) {
        const mLine = document.createElement("div");
        mLine.style.opacity = "0.75";
        mLine.style.fontSize = "12px";
        mLine.textContent = `Manque : ${item.missingFields.join(", ")}`;
        li.appendChild(mLine);
      } else if (item.followUpQuestion && item.status !== "awaiting_info") {
        const qLine = document.createElement("div");
        qLine.style.opacity = "0.8";
        qLine.style.fontSize = "12px";
        qLine.textContent = `Relance : ${item.followUpQuestion}`;
        li.appendChild(qLine);
      }

      if (item.status === "fired" && item.delivery) {
        const dLine = document.createElement("div");
        dLine.style.opacity = "0.65";
        dLine.style.fontSize = "11px";
        if (item.delivery.ok) {
          dLine.textContent = `ntfy : envoyé (HTTP ${item.delivery.status || 200})`;
        } else if (item.delivery.skippedReason === "ntfy_unconfigured") {
          dLine.textContent = "ntfy : sortie non configurée";
        } else {
          dLine.textContent = `ntfy : échec (${item.delivery.error || `HTTP ${item.delivery.status}`})`;
        }
        li.appendChild(dLine);
      }

      listEl.appendChild(li);
    }
  }

  async function loadInterest(status) {
    if (status) currentStatus = status;
    try {
      const res = await fetch(
        `/api/interest?status=${encodeURIComponent(currentStatus)}`,
        { credentials: "same-origin" }
      );
      if (!res.ok) return;
      const data = await res.json();
      if (data && data.success) {
        renderSnapshot(data);
      }
    } catch (_) {}
  }

  function initInterestUi() {
    const btnPending = document.getElementById("interest-tab-pending");
    const btnFired = document.getElementById("interest-tab-fired");
    const btnRefresh = document.getElementById("interest-refresh");

    if (btnPending) {
      btnPending.addEventListener("click", () => loadInterest("active"));
    }
    if (btnFired) {
      btnFired.addEventListener("click", () => loadInterest("fired"));
    }
    if (btnRefresh) {
      btnRefresh.addEventListener("click", () => loadInterest(currentStatus));
    }

    loadInterest(currentStatus);
    setInterval(() => { if (!document.hidden) loadInterest(currentStatus); }, 10000);
    document.addEventListener("visibilitychange", () => { if (!document.hidden) loadInterest(currentStatus); });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initInterestUi);
  } else {
    initInterestUi();
  }
})();
