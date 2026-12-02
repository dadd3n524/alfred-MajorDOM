const os = require("os");
const { execSync } = require("child_process");

class ResourceMonitor {
    constructor({ brainUrl, llamaServerUrl }) {
        this.brainUrl = brainUrl;
        this.llamaServerUrl = llamaServerUrl;
    }

    getLlamaServerUrl() {
        const envUrl = (process.env.OLLAMA_URL || "").trim().replace(/\/+$/, "");
        return envUrl || String(this.getLlamaServerUrl() || "").trim().replace(/\/+$/, "");
    }

    _unusedAnchor() {
        this.lastSnapshot = null;
        this.lastCheckAt = 0;
    }

    getLocalDiskFreeMB() {
        try {
            const out = execSync("df -k . | tail -n 1", { encoding: "utf8", timeout: 2000 });
      const parts = out.trim().split(/\s+/);
      const kb = Number(parts[3]);
      return Number.isFinite(kb) && kb > 0 ? Math.round(kb / 1024) : null;
        } catch (_) {
            return null;
        }
    }

    async getSystemSnapshot(force = false) {
        if (!force && this.lastSnapshot && Date.now() - this.lastCheckAt < 15000) {
            return this.lastSnapshot;
        }

        const totalMemMB = Math.round(os.totalmem() / 1048576);
        const freeMemMB = Math.round(os.freemem() / 1048576);
        const usedMemPct = Math.round(((totalMemMB - freeMemMB) / totalMemMB) * 100);
        const load1m = Number((os.loadavg()[0] || 0).toFixed(2));
        const cpuCount = os.cpus().length || 1;
        const localDiskFreeMB = this.getLocalDiskFreeMB();

        let serverHealth = { reachable: false, storageTarget: "server (SSD M.2)" };
        try {
            const res = await fetch(`${this.brainUrl}/health`, { signal: AbortSignal.timeout(2500) });
            if (res.ok) {
                const data = await res.json();
                serverHealth = {
                    reachable: true,
                    storageTarget: data.storage_path || "server (SSD M.2 principal)",
                    diskFreeGB: data.disk_free_gb ?? data.free_gb ?? null,
                    cpuPct: data.cpu_percent ?? data.cpu ?? null,
                    ramPct: data.ram_percent ?? data.ram ?? null,
                    gpuLoadPct: data.gpu_percent ?? data.gpu ?? null,
                    pcBusy: Boolean(data.pc_gaming || data.pc_busy || false)
                };
            }
        } catch (_) {}

        // Déterminer si les tâches de fond (curiosité passive / tunnels) doivent être freinées
        const reasons = [];
        if (localDiskFreeMB !== null && localDiskFreeMB < 1024) reasons.push(`Disque passerelle faible (${localDiskFreeMB} Mo)`);
        if (usedMemPct > 88) reasons.push(`RAM passerelle saturée (${usedMemPct}%)`);
        if (serverHealth.diskFreeGB !== null && serverHealth.diskFreeGB < 5) reasons.push(`SSD M.2 server faible (${serverHealth.diskFreeGB} Go)`);
        if (serverHealth.cpuPct !== null && serverHealth.cpuPct > 80) reasons.push(`CPU server chargé (${serverHealth.cpuPct}%)`);
        if (serverHealth.gpuLoadPct !== null && serverHealth.gpuLoadPct > 80) reasons.push(`GPU server chargé (${serverHealth.gpuLoadPct}%)`);
        if (serverHealth.pcBusy) reasons.push(`Machine "pc" occupée (gaming/tâche lourde)`);

        this.lastSnapshot = {
            ts: Date.now(),
            gateway: {
                node: "ulefone (passerelle)",
                usedMemPct,
                freeMemMB,
                load1m,
                cpuCount,
                localDiskFreeMB
            },
            server: serverHealth,
            policy: {
                primaryStorage: "server (SSD M.2)",
                avoidPcUsage: true,
                throttleBackground: reasons.length > 0,
                throttleReasons: reasons
            }
        };
        this.lastCheckAt = Date.now();
        return this.lastSnapshot;
    }

    async buildSelfAwarenessPrompt() {
        const s = await this.getSystemSnapshot();
        const srvDisk = s.server.diskFreeGB !== null ? `${s.server.diskFreeGB} Go libres sur SSD M.2` : "SSD M.2 principal";
        const srvLoad = s.server.cpuPct !== null ? `CPU ${s.server.cpuPct}%` : "nominal";
        const statusLine = s.policy.throttleBackground
            ? `ALERTE CHARGE (${s.policy.throttleReasons.join(", ")}) -> Limite les opérations lourdes et réponds de façon concise.`
            : "Ressources nominales.";

        return `[CONSCIENCE MATÉRIELLE & LIMITES SYSTÈME]
- Architecture : Passerelle mobile (Ulefone, RAM ${s.gateway.usedMemPct}%, disque local ${s.gateway.localDiskFreeMB ?? "?"} Mo libres) reliée au nœud "server" (Gervais + RX 580, stockage principal : ${srvDisk}, charge : ${srvLoad}).
- Règle stricte : Toujours privilégier le stockage SSD M.2 de "server" pour l'archivage/RAG. Ne jamais solliciter la mémoire ni le GPU de la machine "pc" (poste gaming) en arrière-plan.
- État actuel : ${statusLine}`;
    }
}

module.exports = { ResourceMonitor };
