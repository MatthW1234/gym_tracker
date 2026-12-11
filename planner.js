// Inputs and recommendations use kilograms internally, including per-hand loads.
const IronPlanner = (() => {
  const days = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000);
  const dates = (rows) => [...new Set(rows.map((r) => r.date))].sort().reverse();
  function interval(history, fallback) {
    const gaps = history
      .slice(0, 7)
      .map((date, i) => (history[i + 1] ? days(history[i + 1], date) : 0))
      .filter((n) => n > 0 && n <= Math.max(21, fallback * 2))
      .sort((a, b) => a - b);
    return gaps.length >= 3 ? gaps[Math.floor(gaps.length / 2)] : fallback;
  }
  function settings(item) {
    const low = Number(item.minReps || item.targetReps || 8);
    return {
      ...item,
      targetSets: Number(item.targetSets) || 3,
      minReps: low,
      maxReps: Number(item.maxReps || item.targetReps || 12),
      targetReps: low,
    };
  }
  function nextLoad(ex, load, reverse = false) {
    const gear = ex.gear || {};
    const sign = (gear.assisted ? -1 : 1) * (reverse ? -1 : 1);
    const mask = gear.loads || [];
    if (mask.length) {
      const ordered = [...mask].sort((a, b) => sign * (a - b));
      return ordered.find((n) => sign * (n - load) > 0.0001) ?? null;
    }
    const candidate = load + sign * (gear.step || 0);
    return gear.step > 0 &&
      candidate >= 0 &&
      (candidate > 0 || gear.assisted || ex.loadType === "bodyweight")
      ? candidate
      : null;
  }
  function historyFor(entries, exerciseId, date, currentSession) {
    return entries.filter(
      (e) =>
        e.exerciseId === exerciseId &&
        e.date <= date &&
        (currentSession == null || e.sessionId !== currentSession) &&
        !["warm-up", "drop"].includes(e.kind),
    );
  }
  function comparableSessions(history, ex, cfg) {
    const sessions = new Map();
    for (const e of history) {
      if (
        (e.loadType && e.loadType !== ex.loadType) ||
        !(ex.loadType === "timed" ? e.durationSec > 0 : e.reps > 0) ||
        (e.range && !cfg.anyRange && e.range !== cfg.minReps + "-" + cfg.maxReps) ||
        (e.role || null) !== (cfg.role || null)
      ) continue;
      const key = e.sessionId || e.date;
      if (!sessions.has(key)) sessions.set(key, []);
      sessions.get(key).push(e);
    }
    return [...sessions.values()].reverse().sort((a, b) => b[0].date.localeCompare(a[0].date));
  }
  function lastComparableSet(entries, ex, row, session, index) {
    const role = row.targets[index].role;
    const indexInRole = row.targets.slice(0, index).filter((target) => target.role === role).length;
    const history = historyFor(entries, ex.id, session.date, session.id);
    const [last] = comparableSessions(history, ex, { ...row, role });
    if (!last) return null;
    const entry = last[indexInRole] || last[last.length - 1];
    return {
      date: entry.date,
      load: ex.loadType === "bodyweight" ? entry.addedPortionKg || 0 : entry.weightKg,
      reps: ex.loadType === "timed" ? entry.durationSec : entry.reps,
    };
  }
  function suggestManualSet(ex, entries, exMap, date) {
    const timed = ex.loadType === "timed";
    const bodyweight = ex.loadType === "bodyweight";
    const loadOf = (entry) => bodyweight ? entry.addedPortionKg ?? 0 : entry.weightKg;
    const history = historyFor(entries, ex.id, date).filter((entry) => {
      const load = loadOf(entry);
      return Number.isFinite(load) &&
        (bodyweight || timed || ex.gear?.assisted ? load >= 0 : load > 0);
    });
    const config = { minReps: timed ? 20 : 8, maxReps: timed ? 30 : 12 };
    const groups = comparableSessions(history, ex, config);
    const [recent] = comparableSessions(history, ex, { anyRange: true });
    const latest = recent?.[recent.length - 1];
    if (latest && (latest.date === date || latest.date > (groups[0]?.[0].date || ""))) {
      return {
        load: loadOf(latest),
        reps: timed ? latest.durationSec : latest.reps,
        reason: latest.date === date ? "Repeat your last working set today." :
          "Use your last working set as a starting point.",
      };
    }
    // A manual day has no prescribed set count or effort rating. Use the last
    // comparable session's count and confirm the ceiling before raising load.
    const plan = prescribe(
      { ...config, targetSets: Math.min(groups[0]?.length || 1, 100), confirmTwice: true },
      ex, history, exMap, date, null, 7, false, null,
    );
    let reason = plan.reason;
    if (plan.askLoad) reason = "Rep goal reached. Repeat this load or set up available weights in Exercises.";
    if (timed && reason.startsWith("Duration goal reached")) reason = "Duration goal reached. Repeat or choose a new target.";
    return { ...plan.targets[0], reason };
  }
  function prescribe(item, ex, entries, exMap, date, routineId, cadence, fullBreak, sessionId) {
    const cfg = settings(item);
    if (cfg.topBackoff && cfg.targetSets > 1) {
      const plans = ["top", "back-off"].map((role) => {
        const sets = role === "top" ? 1 : cfg.targetSets - 1;
        const part = prescribe(
          { ...cfg, topBackoff: false, role, targetSets: sets },
          ex,
          entries,
          exMap,
          date,
          routineId,
          cadence,
          fullBreak,
          sessionId,
        );
        return { ...part, targets: part.targets.map((t) => ({ ...t, role })) };
      });
      const targets = plans.flatMap((p) => p.targets);
      return {
        ...cfg,
        name: ex.name,
        loadType: ex.loadType,
        targets,
        original: targets.map((t) => ({ ...t })),
        reason: "Top set: " + plans[0].reason + " Back-off: " + plans[1].reason,
        overdue: plans[0].overdue,
        askLoad: false,
      };
    }
    const timed = ex.loadType === "timed",
      body = ex.loadType === "bodyweight";
    const history = historyFor(entries, ex.id, date, sessionId);
    const exposures = dates(history);
    const age = exposures.length ? days(exposures[0], date) : null;
    const overdue = age !== null && age >= (cfg.gapMultiple || 2) * interval(exposures, cadence);
    const related = dates(
      entries.filter(
        (e) => e.date <= date && e.exerciseId !== ex.id && exMap[e.exerciseId]?.muscle === ex.muscle,
      ),
    );
    const groups = comparableSessions(history, ex, cfg);
    const last = groups[0] || [];
    const count = fullBreak && cfg.targetSets > 1 ? cfg.targetSets - 1 : cfg.targetSets;
    const loadOf = (e) => (body ? e.addedPortionKg || 0 : e.weightKg);
    const value = (e) => (timed ? e.durationSec : e.reps);
    const targets = Array.from({ length: count }, (_, i) => {
      const e = last[i] || last[last.length - 1];
      return {
        load: e ? loadOf(e) : body || timed ? 0 : null,
        reps: e ? Math.max(1, Math.min(cfg.maxReps, value(e))) : cfg.minReps,
      };
    });
    let reason = "Choose a comfortable first set to establish a baseline.";
    let askLoad = false;
    if (last.length) {
      const staged = last[0].trialLoad;
      const failedIncreases = groups.slice(1, 9).filter((group, i) => {
        const previous = groups[i + 2];
        if (!previous || group[0].limited) return false;
        const change = (loadOf(group[0]) - loadOf(previous[0])) * (ex.gear?.assisted ? -1 : 1);
        return change > 0.001 && (value(group[0]) < cfg.minReps || group[0].effort === "maximal");
      }).length;
      const confirmTwice = cfg.confirmTwice || failedIncreases >= 2;
      const complete =
        last.length >= cfg.targetSets && last.slice(0, cfg.targetSets).every((e) => !e.limited);
      const sameLoad = last
        .slice(0, cfg.targetSets)
        .every((e) => Math.abs(loadOf(e) - loadOf(last[0])) < 0.0001);
      const topped = (g) =>
        g.length >= cfg.targetSets &&
        g
          .slice(0, cfg.targetSets)
          .every(
            (e) =>
              value(e) >= cfg.maxReps &&
              Math.abs(loadOf(e) - loadOf(last[0])) < 0.0001 &&
              e.effort !== "maximal" &&
              !e.limited,
          );
      if (fullBreak || overdue) {
        reason = "Return session. Check your first set before progressing.";
      } else if (
        complete &&
        !cfg.locked &&
        staged != null &&
        last[0].effort !== "maximal" &&
        value(last[0]) >= cfg.minReps &&
        Math.abs(loadOf(last[0]) - staged) < 0.0001 &&
        !sameLoad
      ) {
        const transition = targets.find((t) => Math.abs(t.load - staged) > 0.0001);
        if (transition) {
          transition.load = staged;
          transition.reps = cfg.minReps;
        }
        targets[0].trialLoad = staged;
        reason = "First set confirmed. Try the new load on one more set.";
      } else if (
        !fullBreak &&
        !overdue &&
        last.every((e) => e.limited && e.effort !== "maximal" && value(e) >= cfg.minReps) &&
        groups[1]
      ) {
        const previous = groups.find((g) => g.every((e) => !e.limited));
        if (previous)
          targets.forEach((t, i) => {
            const old = previous[i];
            if (old && Math.abs(loadOf(old) - t.load) < 0.0001)
              t.reps = Math.min(cfg.maxReps, Math.max(t.reps, Math.min(value(old), t.reps + 1)));
          });
        reason = "Return session completed. Resume your usual set count and rebuild reps.";
      } else if (cfg.locked || !complete) {
        reason = cfg.locked
          ? "Targets locked at your last performance."
          : "Repeat your last targets and reassess.";
      } else if (sameLoad && topped(last) && (!confirmTwice || (groups[1] && topped(groups[1])))) {
        const load = nextLoad(ex, targets[0].load);
        if (load !== null && !timed) {
          const big = Math.abs(load - targets[0].load) > Math.max(0.001, targets[0].load * 0.12);
          targets.slice(0, big ? 1 : count).forEach((t) => {
            t.load = load;
            t.reps = cfg.minReps;
          });
          if (big) targets[0].trialLoad = load;
          reason = big
            ? "Large equipment jump. Trial the next load on set one."
            : "All sets reached the ceiling. Try the next available load.";
        } else {
          askLoad = !timed;
          reason = timed
            ? "Duration goal reached. Repeat or edit the routine range."
            : "Range complete. Confirm the next equipment setting or repeat.";
        }
      } else if (
        groups.length >= 2 &&
        groups
          .slice(0, 2)
          .every(
            (g) =>
              g.length >= cfg.targetSets &&
              g.every(
                (e) =>
                  value(e) < cfg.minReps && !e.limited && Math.abs(loadOf(e) - loadOf(last[0])) < 0.0001,
              ),
          )
      ) {
        const lighter = nextLoad(ex, targets[0].load, true);
        if (lighter !== null)
          targets.forEach((t) => {
            t.load = lighter;
            t.reps = cfg.minReps;
          });
        reason =
          lighter !== null
            ? "Below range twice. Try one easier equipment setting."
            : "Below range twice. Review the working load.";
      } else {
        const target = [...targets].reverse().sort((a, b) => a.reps - b.reps)[0];
        if (
          !last.some((e) => e.effort === "maximal") &&
          target.reps < cfg.maxReps &&
          target.reps >= cfg.minReps
        ) {
          target.reps += 1;
          reason = timed
            ? "Aim for one more second on the shortest set."
            : "Aim for one more rep on the lowest-rep set.";
        } else reason = "Repeat these targets to confirm the working range.";
        if (confirmTwice && topped(last))
          reason =
            "Repeat the ceiling once before increasing." +
            (failedIncreases >= 2 ? " Two recent load increases were difficult." : "");
        if (
          groups.length >= 3 &&
          groups
            .slice(0, 3)
            .every(
              (g) =>
                g.length === last.length &&
                g.every((e, i) => value(e) === value(last[i]) && loadOf(e) === loadOf(last[i])),
            )
        )
          reason += " Three similar sessions. Review rest or exercise order.";
      }
    }
    if (age !== null) reason += " Last trained " + age + "d ago.";
    if (overdue && related.length) reason += " Related work " + days(related[0], date) + "d ago.";
    return {
      ...cfg,
      name: ex.name,
      loadType: ex.loadType,
      targets,
      original: targets.map((t) => ({ ...t })),
      reason,
      askLoad,
      overdue,
      sourceDate: last[0]?.date || null,
      sourceSets: last.map((e) => ({ load: loadOf(e), reps: value(e) })),
    };
  }
  function plan(routine, exercises, entries, completed, week, date, id, trainedElsewhere = false) {
    const exMap = Object.fromEntries(exercises.map((e) => [e.id, e]));
    const routineDates = dates(
      completed.filter((s) => s.finished && s.routineId === routine.id && s.date <= date),
    );
    const slots = Object.values(week).filter((r) => r === routine.id).length;
    const cadence = interval(routineDates, routine.intervalDays || (slots ? 7 / slots : 7));
    const strengthDates = dates(entries.filter((e) => e.date <= date));
    const gap = strengthDates.length ? days(strengthDates[0], date) : null;
    const fullBreak =
      !trainedElsewhere &&
      gap !== null &&
      gap >= Math.max(routine.returnDays || 21, 2 * interval(strengthDates, 7));
    const age = routineDates.length ? days(routineDates[0], date) : null;
    return {
      id,
      routineId: routine.id,
      name: routine.name,
      date,
      gap,
      fullBreak,
      age,
      overdue: age !== null && age >= cadence * (routine.gapMultiple || 2),
      items: routine.items
        .filter((i) => exMap[i.exerciseId])
        .map((i) =>
          prescribe(
            { ...i, gapMultiple: routine.gapMultiple || 2 },
            exMap[i.exerciseId],
            entries,
            exMap,
            date,
            routine.id,
            cadence,
            fullBreak,
            id,
          ),
        ),
    };
  }
  return { settings, nextLoad, plan, prescribe, lastComparableSet, suggestManualSet };
})();
