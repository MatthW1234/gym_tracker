const IronCoverage = (() => {
  // Starting tags for the built-in catalogue. A saved array, including an
  // empty array, takes precedence. User-defined names never imply a mapping.
  const builtInSupport = new Map([
    ["bench-press", ["Shoulders", "Triceps"]],
    ["incline-bench", ["Shoulders", "Triceps"]],
    ["overhead-press", ["Triceps"]],
    ["dips", ["Chest", "Shoulders"]],
    ["deadlift", ["Glutes", "Hamstrings", "Traps"]],
    ["barbell-row", ["Biceps", "Shoulders"]],
    ["pull-up", ["Biceps"]],
    ["lat-pulldown", ["Biceps"]],
    ["squat", ["Glutes"]],
    ["leg-press", ["Glutes"]],
    ["romanian-deadlift", ["Glutes", "Back"]],
    ["lunges", ["Glutes"]],
  ]);

  function supportingMuscles(exercise) {
    if (!exercise) return [];
    const tags = Array.isArray(exercise.secondaryMuscles)
      ? exercise.secondaryMuscles
      : builtInSupport.get(exercise.id) || [];
    return [...new Set(tags)].filter((muscle) => muscle !== exercise.muscle);
  }

  function isWorkingSet(entry) {
    return (!entry.kind || entry.kind === "working") &&
      [entry.reps, entry.durationSec].some((value) => Number.isFinite(value) && value > 0);
  }

  function summarise(entries, exercises, sessions, muscleGroups, start, end) {
    const exerciseById = new Map(exercises.map((exercise) => [exercise.id, exercise]));
    const sessionById = new Map(sessions.map((session) => [session.id, session]));
    const byMuscle = new Map(muscleGroups.map((muscle) => [muscle, {
      muscle, directSets: 0, directDays: new Set(), supportingSets: 0,
    }]));
    const sources = { saved: 0, custom: 0, manual: 0 };
    let untagged = 0;
    for (const entry of entries) {
      if (!entry.date || entry.date < start || entry.date > end || !isWorkingSet(entry)) continue;
      const session = sessionById.get(entry.sessionId);
      if (session?.mode === "custom") sources.custom++;
      else if (entry.routineId || session?.routineId) sources.saved++;
      else sources.manual++;

      const exercise = exerciseById.get(entry.exerciseId);
      const primary = byMuscle.get(exercise?.muscle);
      if (primary) {
        primary.directSets++;
        primary.directDays.add(entry.date);
      } else {
        untagged++;
      }
      for (const muscle of supportingMuscles(exercise)) {
        const count = byMuscle.get(muscle);
        if (count) count.supportingSets++;
      }
    }
    return {
      sources,
      untagged,
      total: sources.saved + sources.custom + sources.manual,
      muscles: [...byMuscle.values()].map((row) => ({ ...row, directDays: row.directDays.size })),
    };
  }

  function previewTagImport(file, exercises, validPrimary, muscleGroups) {
    if (file?.format !== "iron-log-muscle-tags" || file.version !== 1 ||
        !Array.isArray(file.tags) || !file.tags.length) {
      throw new Error("Choose an Iron Log muscle tag file.");
    }
    const byId = new Map(exercises.map((exercise) => [exercise.id, exercise]));
    const seen = new Set();
    const updates = new Map();
    let missing = 0;
    let alreadyApplied = 0;
    let kept = 0;
    for (const tag of file.tags) {
      if (typeof tag?.id !== "string" || !tag.id || seen.has(tag.id) ||
          !validPrimary.includes(tag.originalPrimary) || !validPrimary.includes(tag.primary) ||
          !Array.isArray(tag.supporting) ||
          tag.supporting.some((muscle) => !muscleGroups.includes(muscle) || muscle === tag.primary) ||
          new Set(tag.supporting).size !== tag.supporting.length) {
        throw new Error("This tag file contains an invalid or duplicated exercise mapping.");
      }
      seen.add(tag.id);
      const exercise = byId.get(tag.id);
      if (!exercise) {
        missing++;
        continue;
      }
      const current = supportingMuscles(exercise);
      if (exercise.muscle === tag.primary && current.length === tag.supporting.length &&
          current.every((muscle) => tag.supporting.includes(muscle))) {
        alreadyApplied++;
        continue;
      }
      if ((exercise.muscle !== tag.originalPrimary && exercise.muscle !== tag.primary) ||
          Array.isArray(exercise.secondaryMuscles)) {
        kept++;
        continue;
      }
      updates.set(exercise.id, { muscle: tag.primary, secondaryMuscles: tag.supporting });
    }
    return { updates, missing, alreadyApplied, kept };
  }

  function normaliseName(name) {
    return name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
      .replace(/[^a-z0-9]+/g, " ").trim()
      .replace(/\bpull down(s?)\b/g, "pulldown$1")
      .replace(/\bpull up(s?)\b/g, "pullup$1")
      .replace(/\b(pull|pulldown|pullup|row|curl|press)es\b/g, "$1")
      .replace(/\b(pull|pulldown|pullup|row|curl)s\b/g, "$1");
  }

  function movementName(name) {
    // Strip known stack labels only at the end. Grip, stance and load type can
    // distinguish movements and remain searchable.
    return normaliseName(name.replace(
      /\s*(?:\((?:normal cable|alternate cable|other machine|(?:cable )?stack [^)]*)\)|(?:alternate|(?:cable )?stack [a-z0-9]+))\s*$/i, "",
    ));
  }

  function matchScore(query, name) {
    const normal = normaliseName(name);
    if (query.normal === normal) return 100;
    const movement = movementName(name);
    if (query.movement === movement) return 90;
    const terms = movement.split(" ");
    const matches = query.terms.every((term, index) => terms.some((word) =>
      word === term || (index === query.terms.length - 1 && term.length >= 3 && word.startsWith(term)),
    ));
    return matches ? 50 - Math.abs(terms.length - query.terms.length) : 0;
  }

  function suggestTags(name, exercises, catalogue, muscleGroups) {
    const movement = movementName(name);
    if (movement.length < 3) return [];
    const query = { normal: normaliseName(name), movement, terms: movement.split(" ") };
    const byScore = (a, b) => b.score - a.score || a.name.localeCompare(b.name);
    const saved = exercises
      .filter((exercise) => muscleGroups.includes(exercise.muscle))
      .map((exercise) => ({
        key: "saved:" + exercise.id,
        name: exercise.name,
        primary: [exercise.muscle],
        supporting: supportingMuscles(exercise).filter((muscle) => muscleGroups.includes(muscle)),
        score: matchScore(query, exercise.name),
      }))
      .filter(({ score }) => score > 0).sort(byScore).slice(0, 3);
    const common = catalogue.map((exercise) => ({
      ...exercise,
      key: "catalogue:" + exercise.id,
      score: Math.max(...[exercise.name, ...exercise.aliases].map((alias) => matchScore(query, alias))),
    })).filter(({ score }) => score > 0).sort(byScore).slice(0, 4);
    return [...saved, ...common];
  }

  return { supportingMuscles, summarise, previewTagImport, suggestTags };
})();
