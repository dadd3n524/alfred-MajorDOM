const fs = require("fs");
const path = require("path");

class CuriosityEngine {
  constructor(options = {}) {
    this.nowProvider = options.nowProvider || (() => new Date().toISOString());
    this.topics = new Map();
    this.questions = [];
    this.timeline = [];
    this.links = [];

    this.maxTimeline = options.maxTimeline || 500;
    this.maxQuestions = options.maxQuestions || 300;
    this.maxBranchFactor = options.maxBranchFactor || 4;
    this.maxDepth = options.maxDepth || 3;
    this.seq = 0;

    this.curiosityDrive = options.initialDrive || 1.0;
    this.growthFactor = options.growthFactor || 1.35;
    this.maxCuriosityDrive = options.maxCuriosityDrive || 4.0;
  }

  nextId(prefix) {
    this.seq += 1;
    return `${prefix}-${Date.now()}-${this.seq}`;
  }

  formatElapsed(minutes) {
    const mins = Math.max(0, Math.round(Number(minutes) || 0));
    if (mins < 1) return "à l'instant";
    if (mins < 60) return `${mins} min`;
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    return m ? `${h} h ${m} min` : `${h} h`;
  }

  now() {
    return this.nowProvider();
  }

  recordEvent(kind, summary, topicIds = [], meta = null) {
    const ts = this.now();
    const entry = { timestamp: ts, kind, summary, topicIds };
    if (meta) entry.meta = meta;
    this.timeline.push(entry);
    if (this.timeline.length > this.maxTimeline) {
      this.timeline.shift();
    }
    return ts;
  }

  upsertTopic(id, label, boost = 0.25, note = null) {
    const ts = this.now();
    const prev = this.topics.get(id) || {
      id,
      label: label || id,
      salience: 0.35,
      tier: "optionnel",
      createdAt: ts,
      lastSeenAt: ts,
      touches: 0,
      history: [],
      notes: []
    };

    const elapsedHours = Math.max(0, (Date.parse(ts) - Date.parse(prev.lastSeenAt)) / 3600000);
    const decay = Math.min(0.3, elapsedHours * 0.01);
    const nextSalience = Math.max(0.05, Math.min(1.0, prev.salience - decay + boost));

    prev.label = label || prev.label;
    prev.salience = Number(nextSalience.toFixed(4));
    prev.lastSeenAt = ts;
    prev.touches += 1;

    prev.history.push({
      at: ts,
      salience: prev.salience,
      tier: prev.tier,
      elapsedHoursFromPrev: Number(elapsedHours.toFixed(2))
    });
    if (prev.history.length > 50) prev.history.shift();

    if (note) prev.notes.push({ at: ts, text: note });

    this.topics.set(id, prev);
    this.rebalanceTiers();
    this.recordEvent("topic_update", `Sujet "${prev.label}" (score ${prev.salience}, niveau ${prev.tier})`, [id]);
    return prev;
  }

  linkTopics(fromId, toId, relation = "resonance", strengthBoost = 0.12) {
    if (!fromId || !toId || fromId === toId) return null;
    if (!this.topics.has(fromId) || !this.topics.has(toId)) return null;

    const ts = this.now();
    const existing = this.links.find(
      l => (l.fromId === fromId && l.toId === toId) || (l.fromId === toId && l.toId === fromId)
    );

    if (existing) {
      existing.strength = Number(Math.min(1.0, existing.strength + strengthBoost).toFixed(4));
      existing.relation = relation || existing.relation;
      existing.lastCrossedAt = ts;
    } else {
      this.links.push({
        fromId,
        toId,
        relation,
        strength: Number(Math.min(1.0, 0.35 + strengthBoost).toFixed(4)),
        discoveredAt: ts,
        lastCrossedAt: ts
      });
    }

    this.curiosityDrive = Number(
      Math.min(this.maxCuriosityDrive, this.curiosityDrive * this.growthFactor).toFixed(4)
    );

    const a = this.topics.get(fromId);
    const b = this.topics.get(toId);
    a.salience = Number(Math.min(1.0, a.salience + strengthBoost * 0.5).toFixed(4));
    b.salience = Number(Math.min(1.0, b.salience + strengthBoost * 0.4).toFixed(4));
    this.rebalanceTiers();

    this.recordEvent(
      "topic_link",
      `Lien (${relation}) entre "${a.label}" et "${b.label}" · curiosité=${this.curiosityDrive}`,
      [fromId, toId]
    );
    return existing || this.links[this.links.length - 1];
  }

  rebalanceTiers() {
    const all = Array.from(this.topics.values()).sort((a, b) => b.salience - a.salience);
    all.forEach((t, idx) => {
      if (t.salience >= 0.72 || idx === 0) t.tier = "prioritaire";
      else if (t.salience >= 0.42) t.tier = "accessoire";
      else t.tier = "optionnel";
    });
  }

  inspectTemporalArc(topicId) {
    const topic = this.topics.get(topicId);
    if (!topic) return null;
    const nowTs = this.now();
    const nowMs = Date.parse(nowTs);
    const lastMs = Date.parse(topic.lastSeenAt);
    const prevSnap = topic.history.length >= 2 ? topic.history[topic.history.length - 2] : null;

    return {
      topicId: topic.id,
      now: nowTs,
      minutesSinceLastTouch: Math.max(0, Math.round((nowMs - lastMs) / 60000)),
      previousSnapshot: prevSnap,
      salienceDeltaFromPrev: prevSnap ? Number((topic.salience - prevSnap.salience).toFixed(4)) : 0,
      timelineEventsCount: this.timeline.length
    };
  }

  normalizeQuestionSignature(prompt) {
    return String(prompt || "")
      .replace(/\d{4}-\d{2}-\d{2}T[\d:.]+Z/g, "<ts>")
      .replace(/\b\d+\s*min\b/gi, "<dur>")
      .toLowerCase()
      .replace(/\s+/g, " ")
      .trim();
  }

  generateCuriosityQuestions(topic, depth = 1) {
    if (!topic || depth > this.maxDepth) return [];
    const ts = this.now();
    const arc = this.inspectTemporalArc(topic.id);
    const ageMin = arc ? arc.minutesSinceLastTouch : 0;
    const elapsedLabel = this.formatElapsed(ageMin);
    const timePhrase = ageMin < 1 ? "à l'instant" : `après ${elapsedLabel}`;
    const sincePhrase = ageMin < 1 ? "depuis l'instant initial" : `depuis ${elapsedLabel}`;

    const neighborLinks = this.links.filter(l => l.fromId === topic.id || l.toId === topic.id);
    const partnerId = neighborLinks.length
      ? (neighborLinks[0].fromId === topic.id ? neighborLinks[0].toId : neighborLinks[0].fromId)
      : null;
    const partner = partnerId ? this.topics.get(partnerId) : null;

    const byTier = {
      prioritaire: [
        `À l'instant présent (${ts}), quel point critique sur "${topic.label}" exige une vérification immédiate (${timePhrase}) ?`,
        `Quelle hypothèse centrale sur "${topic.label}" est la plus fragile face à la réalité actuelle ?`,
        partner
          ? `Comment l'évolution récente de "${topic.label}" impacte-t-elle concrètement "${partner.label}" ?`
          : `Quel angle mort pourrait bloquer l'avancée sur "${topic.label}" ?`
      ],
      accessoire: [
        `Quel éclairage de contexte "${topic.label}" apporte-t-il à l'instant présent (${ts}) ?`,
        partner
          ? `En quoi "${topic.label}" nuance-t-il ou complète-t-il "${partner.label}" sur la ligne du passé ?`
          : `Quel lien secondaire relie "${topic.label}" aux sujets prioritaires actuels ?`,
        `Qu'est-ce qui a changé dans le rapport à "${topic.label}" ${sincePhrase} ?`
      ],
      optionnel: [
        `Quelle piste audacieuse ou inattendue autour de "${topic.label}" mérite un test d'idée à ${ts} ?`,
        `Quel croisement surprenant pourrais-je faire entre "${topic.label}" et un sujet d'un autre niveau ?`,
        `Si cet aspect optionnel ("${topic.label}") devenait central demain, qu'est-ce que cela transformerait ?`
      ]
    };

    const primaryPool = [...(byTier[topic.tier] || byTier.optionnel)];
    if (ageMin >= 30) {
      primaryPool.unshift(
        `Après ${elapsedLabel} sans réévaluation, "${topic.label}" a-t-il évolué dans le temps par rapport à ${ts} ?`
      );
    }

    const fallbackPool = [
      ...primaryPool,
      ...byTier.prioritaire,
      ...byTier.accessoire,
      ...byTier.optionnel,
      `Quel écart entre ce que je croyais antérieurement et ce que j'observe à ${ts} sur "${topic.label}" ?`
    ];

    const existingOpenSigs = new Set(
      this.questions
        .filter(q => q.status === "open" && q.topicId === topic.id)
        .map(q => this.normalizeQuestionSignature(q.prompt))
    );

    const targetCount = Math.max(
      1,
      Math.min(this.maxBranchFactor, Math.ceil(this.curiosityDrive))
    );

    const uniqueCreated = [];
    for (const prompt of fallbackPool) {
      if (uniqueCreated.length >= targetCount) break;
      const sig = this.normalizeQuestionSignature(prompt);
      if (existingOpenSigs.has(sig)) continue;
      existingOpenSigs.add(sig);
      uniqueCreated.push({
        id: this.nextId(`${topic.id}-d${depth}-q${uniqueCreated.length}`),
        topicId: topic.id,
        tier: topic.tier,
        depth,
        driveAtCreation: this.curiosityDrive,
        prompt,
        priority: Number(Math.min(1.0, (topic.salience * this.curiosityDrive) / (depth * 1.4)).toFixed(4)),
        createdAt: ts,
        status: "open"
      });
    }

    this.questions.push(...uniqueCreated);
    if (this.questions.length > this.maxQuestions) {
      this.questions.splice(0, this.questions.length - this.maxQuestions);
    }
    return uniqueCreated;
  }

  tick() {
    const ts = this.now();
    const list = Array.from(this.topics.values());
    if (!list.length) {
      return { timestamp: ts, picked: null, spawnedQuestions: [], curiosityDrive: this.curiosityDrive };
    }

    this.curiosityDrive = Number(Math.max(1.0, this.curiosityDrive * 0.94).toFixed(4));

    const roll = Math.random();
    const targetTier = roll < 0.6 ? "prioritaire" : roll < 0.85 ? "accessoire" : "optionnel";
    const pool = list.filter(t => t.tier === targetTier);
    const candidates = pool.length ? pool : list;
    const picked = candidates[Math.floor(Math.random() * candidates.length)];

    for (const t of list) {
      if (t.id === picked.id) {
        t.salience = Number(Math.min(1.0, t.salience + 0.02).toFixed(4));
      } else {
        t.salience = Number(Math.max(0.05, t.salience - 0.005).toFixed(4));
      }
    }
    this.rebalanceTiers();

    const spawned = this.generateCuriosityQuestions(picked, 1);
    const arc = this.inspectTemporalArc(picked.id);
    this.recordEvent(
      "curiosity_tick",
      `Exploration (${picked.tier}): ${picked.label} · drive=${this.curiosityDrive}`,
      [picked.id],
      { arc }
    );

    return {
      timestamp: ts,
      curiosityDrive: this.curiosityDrive,
      picked,
      temporalArc: arc,
      spawnedQuestions: spawned,
      mapSummary: this.getMapSnapshot()
    };
  }

  resolveQuestion(questionId, insight = "", salienceDelta = 0.05) {
    const q = this.questions.find(item => item.id === questionId);
    if (!q) return null;
    const ts = this.now();
    q.status = "resolved";
    q.resolvedAt = ts;
    q.insight = String(insight || "").slice(0, 300);

    const topic = this.topics.get(q.topicId);
    if (topic) {
      topic.salience = Number(Math.max(0.05, Math.min(1.0, topic.salience + salienceDelta)).toFixed(4));
      topic.lastSeenAt = ts;
      this.rebalanceTiers();
    }
    this.recordEvent("question_resolved", `Question résolue (${q.topicId}): ${q.prompt}`, [q.topicId], { insight: q.insight });
    return q;
  }

  runCycles(steps = 3, stepMinutes = 15) {
    const results = [];
    for (let i = 0; i < steps; i++) {
      const baseMs = Date.parse(this.now());
      const shiftedIso = new Date(baseMs + i * stepMinutes * 60000).toISOString();
      const prevProvider = this.nowProvider;
      this.nowProvider = () => shiftedIso;
      try {
        results.push(this.tick());
      } finally {
        this.nowProvider = prevProvider;
      }
    }
    return results;
  }


  discoverCrossLinks(relation = "croisement-proactif", strengthBoost = 0.1) {
    const list = Array.from(this.topics.values());
    if (list.length < 2) return null;

    const prios = list.filter(t => t.tier === "prioritaire");
    const others = list.filter(t => t.tier !== "prioritaire");
    const a = prios.length ? prios[Math.floor(Math.random() * prios.length)] : list[0];
    const poolB = others.filter(t => t.id !== a.id);
    const bPool = poolB.length ? poolB : list.filter(t => t.id !== a.id);
    if (!bPool.length) return null;
    const b = bPool[Math.floor(Math.random() * bPool.length)];

    return this.linkTopics(a.id, b.id, relation, strengthBoost);
  }

  getNextOpenQuestion() {
    const open = this.questions.filter(q => q.status === "open");
    if (!open.length) return null;
    return open.sort((a, b) => b.priority - a.priority)[0];
  }


  expandQuestion(questionId) {
    const parent = this.questions.find(q => q.id === questionId);
    if (!parent) return [];
    const nextDepth = (parent.depth || 1) + 1;
    if (nextDepth > this.maxDepth) return [];

    const topic = this.topics.get(parent.topicId);
    if (!topic) return [];

    const ts = this.now();
    const subPrompts = [
      `[d${nextDepth} · ${topic.label}] Quel fait précis ou quelle preuve manque encore pour trancher à ${ts} ?`,
      `[d${nextDepth} · ${topic.label}] Quelle conséquence concrète aurait cette réponse sur la suite ?`
    ];

    const created = subPrompts.slice(0, this.maxBranchFactor).map((prompt, i) => ({
      id: this.nextId(`${topic.id}-d${nextDepth}-q${i}`),
      topicId: topic.id,
      parentQuestionId: parent.id,
      tier: topic.tier,
      depth: nextDepth,
      driveAtCreation: this.curiosityDrive,
      prompt,
      priority: Number(Math.max(0.05, Math.min(1.0, parent.priority * 0.72)).toFixed(4)),
      createdAt: ts,
      status: "open"
    }));

    this.questions.push(...created);
    if (this.questions.length > this.maxQuestions) {
      this.questions.splice(0, this.questions.length - this.maxQuestions);
    }
    this.recordEvent(
      "question_expanded",
      `Sous-questions (d${nextDepth}) sur "${topic.label}"`,
      [topic.id],
      { parentQuestionId: parent.id, count: created.length }
    );
    return created;
  }

  getMapSnapshot() {
    const snap = { prioritaire: [], accessoire: [], optionnel: [] };
    for (const t of this.topics.values()) {
      snap[t.tier].push({
        id: t.id,
        label: t.label,
        salience: t.salience,
        touches: t.touches,
        historyPoints: t.history.length
      });
    }
    return snap;
  }


  synthesizeAndResolve(questionId, summary = "", options = {}) {
    const q = this.questions.find(item => item.id === questionId);
    if (!q) return null;

    const ts = this.now();
    const cleanSummary = String(summary || "").trim().slice(0, 320);
    const opensNewLeads = Boolean(options.opensNewLeads);
    const salienceDelta = typeof options.salienceDelta === "number"
      ? options.salienceDelta
      : (opensNewLeads ? 0.08 : 0.03);

    q.status = "resolved";
    q.resolvedAt = ts;
    q.synthesis = cleanSummary;
    q.opensNewLeads = opensNewLeads;

    const topic = this.topics.get(q.topicId);
    if (topic) {
      topic.salience = Number(Math.max(0.05, Math.min(1.0, topic.salience + salienceDelta)).toFixed(4));
      topic.lastSeenAt = ts;
      if (cleanSummary) {
        topic.notes.push({ at: ts, text: `[Synthèse q:${q.id}] ${cleanSummary}` });
        if (topic.notes.length > 40) topic.notes.shift();
      }
      this.rebalanceTiers();
    }

    if (opensNewLeads) {
      this.curiosityDrive = Number(
        Math.min(this.maxCuriosityDrive, this.curiosityDrive * Math.sqrt(this.growthFactor)).toFixed(4)
      );
    } else {
      this.curiosityDrive = Number(Math.max(1.0, this.curiosityDrive * 0.96).toFixed(4));
    }

    this.recordEvent(
      "question_synthesized",
      `Synthèse (${q.topicId}): ${cleanSummary || q.prompt}`,
      [q.topicId],
      { questionId: q.id, opensNewLeads, curiosityDrive: this.curiosityDrive }
    );

    return { question: q, topic: topic || null, curiosityDrive: this.curiosityDrive };
  }

  getTemporalSummary() {
    const ts = this.now();
    const openQuestions = this.questions.filter(q => q.status === "open").length;
    const resolvedQuestions = this.questions.filter(q => q.status === "resolved").length;
    const firstEvent = this.timeline[0] || null;
    const lastEvent = this.timeline[this.timeline.length - 1] || null;

    return {
      present: ts,
      curiosityDrive: this.curiosityDrive,
      topicsCount: this.topics.size,
      linksCount: this.links.length,
      openQuestions,
      resolvedQuestions,
      timelineLength: this.timeline.length,
      pastSpan: {
        from: firstEvent ? firstEvent.timestamp : null,
        to: lastEvent ? lastEvent.timestamp : null
      }
    };
  }


  getStateSnapshot(options = {}) {
    const timelineLimit = typeof options.timelineLimit === "number" ? options.timelineLimit : 10;
    const questionsLimit = typeof options.questionsLimit === "number" ? options.questionsLimit : 10;

    const openQuestions = this.questions
      .filter(q => q.status === "open")
      .sort((a, b) => b.priority - a.priority)
      .slice(0, questionsLimit);

    const recentTimeline = this.timeline.slice(-Math.max(1, timelineLimit));

    return {
      temporal: this.getTemporalSummary(),
      map: this.getMapSnapshot(),
      links: this.links.slice(),
      nextQuestion: openQuestions[0] || null,
      openQuestions,
      recentTimeline
    };
  }

  toJSON() {
    return {
      curiosityDrive: this.curiosityDrive,
      topics: Array.from(this.topics.values()),
      links: this.links,
      questions: this.questions,
      timeline: this.timeline
    };
  }

  saveToFile(filePath) {
    const dir = path.dirname(filePath);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const tmp = filePath + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(this.toJSON(), null, 2), "utf8");
    fs.renameSync(tmp, filePath);
  }

  static loadFromFile(filePath, options = {}) {
    const engine = new CuriosityEngine(options);
    if (!fs.existsSync(filePath)) return engine;
    const raw = JSON.parse(fs.readFileSync(filePath, "utf8"));
    engine.curiosityDrive = typeof raw.curiosityDrive === "number" ? raw.curiosityDrive : engine.curiosityDrive;
    for (const t of (raw.topics || [])) {
      engine.topics.set(t.id, t);
    }
    engine.links = Array.isArray(raw.links) ? raw.links : [];
    engine.questions = Array.isArray(raw.questions) ? raw.questions : [];
    engine.timeline = Array.isArray(raw.timeline) ? raw.timeline : [];
    engine.rebalanceTiers();
    return engine;
  }
}

module.exports = { CuriosityEngine };
