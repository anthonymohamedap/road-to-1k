(function () {
  "use strict";

  const goal = 1000;
  const weekdays = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  const monthFormat = new Intl.DateTimeFormat("en", { month: "long", year: "numeric" });
  const dateFormat = new Intl.DateTimeFormat("en", { month: "short", day: "numeric" });
  const dayFormat = new Intl.DateTimeFormat("en", {
    weekday: "long", month: "long", day: "numeric", year: "numeric"
  });
  const numberFormat = new Intl.NumberFormat("en");
  const compactFormat = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });

  function fromKey(key) {
    const [year, month, day] = key.split("-").map(Number);
    return new Date(year, month - 1, day, 12);
  }

  function toKey(date) {
    const year = String(date.getFullYear()).padStart(4, "0");
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");
    return year + "-" + month + "-" + day;
  }

  function startOfMonth(key) {
    const date = fromKey(key);
    date.setDate(1);
    return date;
  }

  function dayOffset(date, days) {
    const result = new Date(date);
    result.setDate(result.getDate() + days);
    return result;
  }

  function formatReps(total) {
    return numberFormat.format(total) + (total === 1 ? " rep" : " reps");
  }

  function summarize(days, today) {
    const date = fromKey(today);
    const monday = dayOffset(date, -((date.getDay() + 6) % 7));
    const weekStart = toKey(monday);
    const priorStart = toKey(dayOffset(monday, -7));
    const totals = Object.create(null);
    let thisWeek = 0;
    let lastWeek = 0;
    let bestReps = 0;
    let bestDay = "";
    let allReps = 0;
    let allSets = 0;

    for (const [day, sets] of Object.entries(days)) {
      if (day > today) continue;
      const reps = sets.reduce((total, count) => total + count, 0);
      totals[day] = reps;
      allReps += reps;
      allSets += sets.length;
      if (day >= weekStart) thisWeek += reps;
      else if (day >= priorStart) lastWeek += reps;
      if (reps > 0 && (reps > bestReps || (reps === bestReps && day > bestDay))) {
        bestDay = day;
        bestReps = reps;
      }
    }

    return {
      totals, thisWeek, lastWeek, bestReps, bestDay,
      weekStart, priorStart, priorEnd: toKey(dayOffset(monday, -1)),
      average: (totals[today] / (days[today] || []).length) || (allReps / allSets) || 5
    };
  }

  function append(parent, tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    parent.appendChild(element);
    return element;
  }

  function buildMetric(parent, title) {
    const tile = append(parent, "div", "training-metric");
    append(tile, "span", "training-label", title);
    return {
      value: append(tile, "strong", "training-value"),
      detail: append(tile, "small", "training-detail")
    };
  }

  function create({ progress, plan, onOpenDay }) {
    const summary = append(progress, "div", "training-overview");
    const weeks = append(summary, "div", "training-metrics");
    const currentWeek = buildMetric(weeks, "This week");
    const previousWeek = buildMetric(weeks, "Last week");

    const personal = append(summary, "div", "training-record");
    const record = append(personal, "div", "training-record-head");
    const recordText = append(record, "div");
    append(recordText, "span", "training-label", "Personal best day");
    const recordScore = append(recordText, "strong", "training-value");
    const recordDate = append(record, "span", "training-detail");
    const meter = append(personal, "progress", "training-meter");
    meter.max = goal;
    meter.setAttribute("aria-label", "Personal best day toward 1,000 reps");
    const gap = append(personal, "p", "training-detail");

    const calendar = append(progress, "div", "training-calendar");
    append(calendar, "h3", "training-heading", "Training calendar");
    const monthBar = append(calendar, "div", "training-month-bar");
    const previous = append(monthBar, "button", "training-month-button", "‹");
    previous.type = "button";
    previous.setAttribute("aria-label", "Previous month");
    const monthTitle = append(monthBar, "p", "training-month-title");
    monthTitle.setAttribute("aria-live", "polite");
    const next = append(monthBar, "button", "training-month-button", "›");
    next.type = "button";
    next.setAttribute("aria-label", "Next month");

    const weekdayRow = append(calendar, "div", "training-calendar-grid training-weekdays");
    weekdayRow.setAttribute("aria-hidden", "true");
    for (const day of weekdays) append(weekdayRow, "span", "", day);
    const dates = append(calendar, "div", "training-calendar-grid");
    append(calendar, "p", "training-detail", "Select a day to see its sets.");

    const planTotals = append(plan, "div", "training-metrics");
    const repsLeft = buildMetric(planTotals, "Reps left");
    const setsLeft = buildMetric(planTotals, "Sets left");

    let state;
    let stats;
    let visibleMonth;
    let renderedMonth;
    let cells = [];

    previous.addEventListener("click", () => changeMonth(-1));
    next.addEventListener("click", () => changeMonth(1));

    function changeMonth(amount) {
      if (!state) return;
      const month = new Date(visibleMonth);
      month.setMonth(month.getMonth() + amount);
      if (toKey(month) > state.today) return;
      visibleMonth = month;
      renderCalendar();
    }

    function buildMonth(monthKey) {
      dates.textContent = "";
      cells = [];
      monthTitle.textContent = monthFormat.format(visibleMonth);
      const leadingDays = (visibleMonth.getDay() + 6) % 7;
      for (let i = 0; i < leadingDays; i++) append(dates, "span", "training-day-spacer");
      const end = new Date(visibleMonth);
      end.setMonth(end.getMonth() + 1);
      for (let date = visibleMonth; date < end; date = dayOffset(date, 1)) {
        const key = toKey(date);
        const button = append(dates, "button", "training-day");
        button.type = "button";
        append(button, "span", "training-day-number", date.getDate());
        const reps = append(button, "span", "training-day-reps", "–");
        button.addEventListener("click", () => onOpenDay(key));
        cells.push({ key, button, reps, label: dayFormat.format(date) });
      }
      renderedMonth = monthKey;
    }

    function renderCalendar() {
      const monthKey = toKey(visibleMonth);
      if (renderedMonth !== monthKey) buildMonth(monthKey);
      next.disabled = monthKey >= toKey(startOfMonth(state.today));

      for (const { key, button, reps, label } of cells) {
        const total = stats.totals[key] || 0;
        const future = key > state.today;
        const selected = key === state.selectedDay;
        button.disabled = future;
        button.classList.toggle("training-day-active", total > 0);
        button.classList.toggle("training-day-selected", selected);
        if (key === state.today) button.setAttribute("aria-current", "date");
        else button.removeAttribute("aria-current");
        button.setAttribute("aria-label", label + (future ? ", future date" :
          ", " + (total ? formatReps(total) : "no reps logged")) + (selected ? ", selected" : ""));
        const count = total > 9999 ? compactFormat.format(total) : String(total);
        const text = future ? "" : total ? count : "–";
        if (reps.textContent !== text) reps.textContent = text;
      }
    }

    function render(nextState) {
      const selectedDay = nextState.selectedDay || nextState.today;
      if (!state || state.selectedDay !== selectedDay || state.accountId !== nextState.accountId) {
        visibleMonth = startOfMonth(selectedDay);
      }
      state = { ...nextState, selectedDay };
      stats = summarize(state.days, state.today);

      currentWeek.value.textContent = formatReps(stats.thisWeek);
      currentWeek.detail.textContent = dateFormat.format(fromKey(stats.weekStart)) + " to today";
      previousWeek.value.textContent = formatReps(stats.lastWeek);
      previousWeek.detail.textContent = dateFormat.format(fromKey(stats.priorStart)) + "–" + dateFormat.format(fromKey(stats.priorEnd));
      recordScore.textContent = formatReps(stats.bestReps);
      recordDate.textContent = stats.bestDay ? dayFormat.format(fromKey(stats.bestDay)) : "";
      meter.value = Math.min(goal, stats.bestReps);
      gap.textContent = stats.bestReps < goal ? formatReps(goal - stats.bestReps) + " to a 1,000-rep day" : "1,000-rep day reached";

      const done = stats.totals[state.today] || 0;
      const remaining = Math.max(0, state.target - done);
      const estimate = Number.isFinite(state.setsRemaining) ? state.setsRemaining : Math.ceil(remaining / stats.average);
      repsLeft.value.textContent = numberFormat.format(remaining);
      repsLeft.detail.textContent = numberFormat.format(done) + " of " + formatReps(state.target);
      setsLeft.value.textContent = numberFormat.format(estimate);
      setsLeft.detail.textContent = remaining ? "Estimated from your reps per set" : "Daily target reached";

      renderCalendar();
    }

    return { render };
  }

  window.TrackerProgress = { create };
})();
