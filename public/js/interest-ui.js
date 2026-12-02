(function () {
  let currentStatus = "pending";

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

    const counts = (data && data.counts) || { total: 0, pending: 0, fired: 0 };
    countsEl.textContent = `En attente : ${counts.pending} · Déclenchés : ${counts.fired} · Total : ${counts.total}`;

    listEl.innerHTML = "";
    const items = Array.isArray(data && data.items) ? data.items : [];

    if (items.length === 0) {
      const li = document.createElement("li");
      li.textContent =
        currentStatus === "pending"
          ? "Aucun événement en attente."
          : "Aucun événement déclenché.";
      listEl.appendChild(li);
      return;
    }

    for (const item of items) {
      const li = document.createElement("li");
      li.style.marginBottom = "6px";

      const when =
        item.status === "fired"
          ? `Déclenché : ${formatDate(item.firedAt || item.triggerAt)}`
          : `Prévu : ${formatDate(item.triggerAt)}`;

      const mainLine = document.createElement("div");
      mainLine.textContent = `${item.summary || "(sans résumé)"} — ${when}`;
      li.appendChild(mainLine);

      if (item.followUpQuestion) {
        const qLine = document.createElement("div");
        qLine.style.opacity = "0.8";
        qLine.style.fontSize = "12px";
        qLine.textContent = `Relance : ${item.followUpQuestion}`;
        li.appendChild(qLine);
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
      btnPending.addEventListener("click", () => loadInterest("pending"));
    }
    if (btnFired) {
      btnFired.addEventListener("click", () => loadInterest("fired"));
    }
    if (btnRefresh) {
      btnRefresh.addEventListener("click", () => loadInterest(currentStatus));
    }

    loadInterest(currentStatus);
    setInterval(() => loadInterest(currentStatus), 30000);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initInterestUi);
  } else {
    initInterestUi();
  }
})();
