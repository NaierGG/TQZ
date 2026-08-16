"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CandleChart } from "./CandleChart";
import {
  emptyStats,
  levelForXp,
  type ChallengeResult,
  type LeaderboardRow,
  type LearningProgress,
  type LearningReport,
  type PlayerProfile,
  type PlayerStats,
  type PreparedChallenge,
  type Side,
  type TradeSide,
} from "../../lib/game";
import {
  chartHistory,
  FUTURE_CANDLE_COUNT,
} from "../../lib/chart-view";
import { synchronizedRemainingMs } from "../../lib/server-timer";

type Tab = "PLAY" | "RANK" | "STATS" | "PROFILE";
type Phase = "LOADING" | "CHOOSING" | "SUBMITTING" | "EXPLAINING" | "REVEALING" | "RESULT" | "ERROR";
type BetaStatus = "CHECKING" | "LOCKED" | "AUTHORIZED";

type LearningState = {
  progress: LearningProgress;
  report: LearningReport;
  needsBaselineSurvey: boolean;
  needsCompletionSurvey: boolean;
};

const DEFAULT_PROFILE: PlayerProfile = {
  id: "",
  handle: "player_guest",
  isGuest: true,
  totalXp: 0,
  level: 1,
  currentStreak: 0,
  longestStreak: 0,
  skillBand: "NORMAL",
  achievements: [],
};

export function BlindChartApp() {
  const [betaStatus, setBetaStatus] = useState<BetaStatus>("CHECKING");
  const [inviteCode, setInviteCode] = useState("");
  const [gateError, setGateError] = useState("");
  const [gateBusy, setGateBusy] = useState(false);
  const [learningState, setLearningState] = useState<LearningState | null>(null);
  const [surveyBusy, setSurveyBusy] = useState(false);
  const [completionOpen, setCompletionOpen] = useState(false);
  const [completionSubmitted, setCompletionSubmitted] = useState(false);
  const [dailyCompleteOpen, setDailyCompleteOpen] = useState(false);
  const [dailyCheckBusy, setDailyCheckBusy] = useState(false);
  const [tab, setTab] = useState<Tab>("PLAY");
  const [phase, setPhase] = useState<Phase>("LOADING");
  const [challenge, setChallenge] = useState<PreparedChallenge | null>(null);
  const [timerDeadline, setTimerDeadline] = useState(0);
  const [remainingMs, setRemainingMs] = useState(5000);
  const [choice, setChoice] = useState<Side | null>(null);
  const [result, setResult] = useState<(ChallengeResult & { stats?: PlayerStats }) | null>(null);
  const [revealed, setRevealed] = useState(0);
  const [analysisMode, setAnalysisMode] = useState(false);
  const [profile, setProfile] = useState<PlayerProfile>(DEFAULT_PROFILE);
  const [stats, setStats] = useState<PlayerStats>(emptyStats());
  const [leaderboard, setLeaderboard] = useState<LeaderboardRow[]>([]);
  const [rankIsGuest, setRankIsGuest] = useState(true);
  const [error, setError] = useState("");
  const [cardMotion, setCardMotion] = useState("");
  const [menuOpen, setMenuOpen] = useState(false);
  const phaseRef = useRef<Phase>(phase);
  const attemptRef = useRef<string | null>(null);
  const touchStartRef = useRef(0);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const menuCloseRef = useRef<HTMLButtonElement>(null);
  const menuPanelRef = useRef<HTMLDivElement>(null);
  const sessionIdRef = useRef("");

  if (!sessionIdRef.current && typeof crypto !== "undefined") {
    sessionIdRef.current = crypto.randomUUID();
  }

  useEffect(() => {
    phaseRef.current = phase;
  }, [phase]);

  const loadPlayer = useCallback(async () => {
    const [profileResponse, statsResponse] = await Promise.all([
      fetch("/api/profile"),
      fetch("/api/stats"),
    ]);
    if (profileResponse.ok) setProfile(await profileResponse.json());
    if (statsResponse.ok) setStats(await statsResponse.json());
  }, []);

  const loadLearning = useCallback(async () => {
    const response = await fetch("/api/beta/progress");
    if (!response.ok) throw new Error((await response.json()).error);
    const state = (await response.json()) as LearningState;
    setLearningState(state);
    return state;
  }, []);

  const loadChallenge = useCallback(async () => {
    setPhase("LOADING");
    phaseRef.current = "LOADING";
    setError("");
    setChoice(null);
    setResult(null);
    setRevealed(0);
    setAnalysisMode(false);
    setTimerDeadline(0);
    setRemainingMs(5000);
    try {
      const preparedResponse = await fetch("/api/challenges/prepare", { method: "POST" });
      if (preparedResponse.status === 423) {
        const state = await loadLearning();
        setDailyCompleteOpen(state.progress.dayLocked);
        return;
      }
      if (!preparedResponse.ok) throw new Error((await preparedResponse.json()).error);
      const prepared = (await preparedResponse.json()) as PreparedChallenge;
      setChallenge(prepared);
      setLearningState((current) => current ? { ...current, progress: prepared.learning } : current);
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      const requestStartedAt = performance.now();
      const startResponse = await fetch(`/api/challenges/${prepared.token}/start`, {
        method: "POST",
        headers: { "X-Tqz-Session": sessionIdRef.current },
      });
      const responseReceivedAt = performance.now();
      if (!startResponse.ok) throw new Error((await startResponse.json()).error);
      const started = (await startResponse.json()) as { attemptId: string; expiresAt: number; serverNow: number };
      attemptRef.current = started.attemptId;
      const synchronizedRemaining = synchronizedRemainingMs({
        expiresAt: started.expiresAt,
        serverNow: started.serverNow,
        requestStartedAt,
        responseReceivedAt,
      });
      setTimerDeadline(responseReceivedAt + synchronizedRemaining);
      setRemainingMs(synchronizedRemaining);
      phaseRef.current = "CHOOSING";
      setPhase("CHOOSING");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "The next chart could not be loaded.");
      phaseRef.current = "ERROR";
      setPhase("ERROR");
    }
  }, [loadLearning]);

  const beginAuthorizedSession = useCallback(async () => {
    setBetaStatus("AUTHORIZED");
    const state = await loadLearning();
    await loadPlayer();
    if (!state.needsBaselineSurvey) {
      setDailyCompleteOpen(state.progress.dayLocked);
      if (!state.progress.dayLocked) await loadChallenge();
    }
  }, [loadChallenge, loadLearning, loadPlayer]);

  useEffect(() => {
    const startup = window.setTimeout(async () => {
      try {
        const response = await fetch("/api/beta/session");
        const session = (await response.json()) as { authorized: boolean };
        if (session.authorized) await beginAuthorizedSession();
        else setBetaStatus("LOCKED");
      } catch {
        setBetaStatus("LOCKED");
      }
    }, 0);
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("/sw.js").catch(() => undefined);
    }
    return () => window.clearTimeout(startup);
  }, [beginAuthorizedSession]);

  const submitChoice = useCallback(async (nextChoice: Side) => {
    if (phaseRef.current !== "CHOOSING" || !attemptRef.current) return;
    phaseRef.current = "SUBMITTING";
    setPhase("SUBMITTING");
    setChoice(nextChoice);
    setAnalysisMode(false);
    if (navigator.vibrate && nextChoice !== "TIMEOUT") navigator.vibrate(18);
    try {
      const response = await fetch(`/api/attempts/${attemptRef.current}/answer`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ choice: nextChoice, sessionId: sessionIdRef.current }),
      });
      if (!response.ok) throw new Error((await response.json()).error);
      const scored = (await response.json()) as ChallengeResult & { stats?: PlayerStats };
      setResult(scored);
      setLearningState((current) => current ? {
        ...current,
        progress: scored.learning,
        report: scored.learningReport || current.report,
        needsCompletionSurvey: scored.learning.phase === "FREEPLAY"
          ? (scored.learningReport?.confidenceAfter ?? current.report.confidenceAfter) === null
          : current.needsCompletionSurvey,
      } : current);
      if (scored.stats) setStats(scored.stats);
      setProfile((current) => ({
        ...current,
        totalXp: scored.totalXp,
        level: levelForXp(scored.totalXp),
        currentStreak: scored.streak,
        longestStreak: Math.max(current.longestStreak, scored.streak),
      }));
      setRevealed(0);
      const nextPhase = scored.annotation ? "EXPLAINING" : "REVEALING";
      phaseRef.current = nextPhase;
      setPhase(nextPhase);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Your call could not be scored.");
      phaseRef.current = "ERROR";
      setPhase("ERROR");
    }
  }, []);

  useEffect(() => {
    if (phase !== "CHOOSING" || !timerDeadline) return;
    const timer = setInterval(() => {
      const next = Math.max(0, timerDeadline - performance.now());
      setRemainingMs(next);
      if (next <= 0) {
        clearInterval(timer);
        submitChoice("TIMEOUT");
      }
    }, 40);
    return () => clearInterval(timer);
  }, [timerDeadline, phase, submitChoice]);

  useEffect(() => {
    if (phase !== "EXPLAINING") return;
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const timer = window.setTimeout(() => {
      phaseRef.current = "REVEALING";
      setPhase("REVEALING");
    }, reduceMotion ? 120 : 900);
    return () => window.clearTimeout(timer);
  }, [phase]);

  useEffect(() => {
    if (phase !== "REVEALING" || !result) return;
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const timer = setInterval(() => {
      setRevealed((current) => {
        const next = Math.min(current + 1, result.future.length);
        if (next === result.future.length) {
          clearInterval(timer);
          setTimeout(() => {
            phaseRef.current = "RESULT";
            setPhase("RESULT");
            navigator.vibrate?.(result.outcome === "CORRECT" ? [25, 35, 35] : 35);
            fetch("/api/events", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                name: "reveal_completed",
                data: { phase: challenge?.learning.phase || result.learning.phase, sessionId: sessionIdRef.current },
              }),
            }).catch(() => undefined);
            if (result.explanation) {
              fetch("/api/events", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  name: "explanation_viewed",
                  data: { label: result.explanation.label, sessionId: sessionIdRef.current },
                }),
              }).catch(() => undefined);
            }
          }, reduceMotion ? 0 : 180);
        }
        return next;
      });
    }, reduceMotion ? 18 : 100);
    return () => clearInterval(timer);
  }, [challenge, phase, result]);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape" && menuOpen) {
        event.preventDefault();
        closeMenu();
        return;
      }
      if (menuOpen) return;
      if (tab !== "PLAY") return;
      const target = event.target instanceof HTMLElement ? event.target : null;
      if (target?.matches("input, textarea, select, [contenteditable='true']")) return;
      if (event.key.toLowerCase() === "b") submitChoice("BUY");
      if (event.key.toLowerCase() === "s") submitChoice("SELL");
      if (
        (event.key === "ArrowUp" || event.key === " ")
        && phaseRef.current === "RESULT"
        && !target?.closest("button, a")
      ) {
        event.preventDefault();
        nextChart();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

  useEffect(() => {
    if (!menuOpen) return;
    menuCloseRef.current?.focus();
    const panel = menuPanelRef.current;
    if (!panel) return;
    function trapFocus(event: KeyboardEvent) {
      if (event.key !== "Tab") return;
      const focusable = Array.from(
        panel!.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"),
      );
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable.at(-1)!;
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }
    document.addEventListener("keydown", trapFocus);
    return () => document.removeEventListener("keydown", trapFocus);
  }, [menuOpen]);

  useEffect(() => {
    if (tab === "RANK") {
      fetch("/api/rank")
        .then((response) => response.json())
        .then((data) => {
          setLeaderboard(data.rows || []);
          setRankIsGuest(Boolean(data.isGuest));
        })
        .catch(() => undefined);
    }
    if (tab === "STATS") fetch("/api/stats").then((r) => r.json()).then(setStats).catch(() => undefined);
    if (tab === "PROFILE") fetch("/api/profile").then((r) => r.json()).then(setProfile).catch(() => undefined);
  }, [tab]);

  function nextChart() {
    if (phaseRef.current !== "RESULT") return;
    if (learningState?.needsCompletionSurvey) {
      setCompletionOpen(true);
      return;
    }
    if (result?.learning.dayLocked) {
      setDailyCompleteOpen(true);
      return;
    }
    setCardMotion("is-exiting");
    fetch("/api/events", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "next_swipe", data: { sessionId: sessionIdRef.current } }),
    }).catch(() => undefined);
    setTimeout(() => {
      setCardMotion("is-entering");
      loadChallenge();
      setTimeout(() => setCardMotion(""), 260);
    }, 180);
  }

  function touchStart(event: React.TouchEvent) {
    touchStartRef.current = event.touches[0]?.clientY || 0;
  }

  function touchEnd(event: React.TouchEvent) {
    const end = event.changedTouches[0]?.clientY || 0;
    if (touchStartRef.current - end > 54) nextChart();
  }

  function openMenu() {
    if (tab === "PLAY" && phaseRef.current !== "RESULT" && phaseRef.current !== "ERROR") return;
    setMenuOpen(true);
  }

  function closeMenu() {
    setMenuOpen(false);
    window.setTimeout(() => menuButtonRef.current?.focus(), 0);
  }

  function selectTab(nextTab: Tab) {
    setTab(nextTab);
    setMenuOpen(false);
    window.setTimeout(() => menuButtonRef.current?.focus(), 0);
  }

  async function submitInvite(event: React.FormEvent) {
    event.preventDefault();
    if (!inviteCode.trim() || gateBusy) return;
    setGateBusy(true);
    setGateError("");
    try {
      const response = await fetch("/api/beta/access", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: inviteCode }),
      });
      const payload = await response.json() as { error?: string };
      if (!response.ok) throw new Error(payload.error || "Unable to enter the beta.");
      await beginAuthorizedSession();
    } catch (caught) {
      setGateError(caught instanceof Error ? caught.message : "Unable to enter the beta.");
    } finally {
      setGateBusy(false);
    }
  }

  async function submitBaseline(value: number) {
    if (surveyBusy) return;
    setSurveyBusy(true);
    try {
      const response = await fetch("/api/beta/progress", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confidenceBefore: value }),
      });
      if (!response.ok) throw new Error((await response.json()).error);
      const state = await response.json() as LearningState;
      setLearningState(state);
      await loadChallenge();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to save your baseline.");
    } finally {
      setSurveyBusy(false);
    }
  }

  async function checkDailyUnlock() {
    if (dailyCheckBusy) return;
    setDailyCheckBusy(true);
    try {
      const state = await loadLearning();
      if (!state.progress.dayLocked) {
        setDailyCompleteOpen(false);
        await loadChallenge();
      }
    } finally {
      setDailyCheckBusy(false);
    }
  }

  async function submitCompletionReview(payload: {
    confidenceAfter: number;
    explanationHelpfulness: number;
    feedbackText: string;
  }) {
    if (surveyBusy) return;
    setSurveyBusy(true);
    try {
      const response = await fetch("/api/beta/progress", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!response.ok) throw new Error((await response.json()).error);
      const state = await response.json() as LearningState;
      setLearningState(state);
      setCompletionSubmitted(true);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to save your final review.");
    } finally {
      setSurveyBusy(false);
    }
  }

  const displayedCandles = useMemo(() => {
    if (!challenge) return [];
    const useAnalysisHistory = analysisMode && phase === "CHOOSING";
    return [
      ...chartHistory(challenge.candles, useAnalysisHistory),
      ...(result?.future.slice(0, revealed) || []),
    ];
  }, [analysisMode, challenge, phase, result, revealed]);

  const displayedHistoryCount = useMemo(() => {
    if (!challenge) return 0;
    return chartHistory(
      challenge.candles,
      analysisMode && phase === "CHOOSING",
    ).length;
  }, [analysisMode, challenge, phase]);

  const timerProgress = Math.max(0, Math.min(1, remainingMs / 5000));
  const menuAvailable = tab !== "PLAY" || phase === "RESULT" || phase === "ERROR";
  const activeLearning = challenge?.learning || result?.learning || learningState?.progress;

  if (betaStatus !== "AUTHORIZED") {
    return (
      <BetaGate
        status={betaStatus}
        code={inviteCode}
        error={gateError}
        busy={gateBusy}
        onCodeChange={setInviteCode}
        onSubmit={submitInvite}
      />
    );
  }

  if (learningState?.needsBaselineSurvey) {
    return (
      <ConfidenceCheck
        eyebrow="BEFORE YOU START"
        title="How confident are you reading charts?"
        detail="Pick your current level. After 50 blind calls, Tqz will measure the change."
        busy={surveyBusy}
        onChoose={submitBaseline}
      />
    );
  }

  if (dailyCompleteOpen && learningState?.progress.dayLocked) {
    return (
      <DailyComplete
        progress={learningState.progress}
        busy={dailyCheckBusy}
        onCheck={checkDailyUnlock}
      />
    );
  }

  return (
    <main className="app-stage">
      <div className="ambient ambient-one" />
      <div className="ambient ambient-two" />
      <section className="phone-app" aria-label="Tqz trading quiz">
        <header className="topbar">
          <button className="brand" onClick={() => setTab("PLAY")} aria-label="Tqz play">
            <span className="brand-mark"><i /><i /><i /></span>
            <span>Tqz</span>
          </button>
          <div className="topbar-actions">
            <div className="hud" aria-label="Player progress">
              <span className="hud-streak"><i>◆</i> {profile.currentStreak}</span>
              <span className="hud-level">LV.{profile.level}</span>
            </div>
            <button
              ref={menuButtonRef}
              className="menu-trigger"
              onClick={openMenu}
              disabled={!menuAvailable}
              aria-label="Open Tqz menu"
              aria-expanded={menuOpen}
            >
              <i /><i /><i />
            </button>
          </div>
        </header>

        <div className="content-area">
          {tab === "PLAY" ? (
            <section
              className={`play-screen ${cardMotion}`}
              onTouchStart={touchStart}
              onTouchEnd={touchEnd}
              aria-live="polite"
            >
              <div className="play-kicker">
                <span>
                  {activeLearning?.phase !== "FREEPLAY" ? `DAY ${activeLearning?.programDay || 1} · ` : ""}
                  {activeLearning?.phase || "BLIND"}
                  {activeLearning?.total ? ` ${String(activeLearning.current).padStart(2, "0")}/${activeLearning.total}` : ` ${String(stats.played + 1).padStart(2, "0")}`}
                </span>
                <span className={`live-dot ${phase === "CHOOSING" ? "is-live" : ""}`}>
                  <i /> {phase === "CHOOSING" ? "LIVE" : phase === "EXPLAINING" ? "SETUP" : phase === "REVEALING" ? "REVEAL" : "BLIND"}
                </span>
              </div>

              <div className="chart-card">
                {challenge ? (
                  <CandleChart
                    candles={displayedCandles}
                    historyCount={displayedHistoryCount}
                    futureCount={FUTURE_CANDLE_COUNT}
                    interactive={analysisMode && phase === "CHOOSING"}
                    showBarriers={phase === "REVEALING" || phase === "RESULT"}
                    showAnnotation={phase === "EXPLAINING"}
                    annotation={result?.annotation}
                    barrierPct={result?.barrierPct}
                    hitIndex={result?.hitIndex}
                    onAnalysisModeChange={(active) => {
                      if (phaseRef.current !== "CHOOSING") return;
                      setAnalysisMode(active);
                      if (!active) return;
                      fetch("/api/events", {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({
                          name: "analysis_mode_used",
                          data: { sessionId: sessionIdRef.current },
                        }),
                      }).catch(() => undefined);
                    }}
                  />
                ) : (
                  <ChartSkeleton />
                )}

                {phase === "LOADING" ? (
                  <div className="chart-state"><span className="loader" /> LOADING NEXT CHART</div>
                ) : null}
                {phase === "ERROR" ? (
                  <div className="chart-state error-state">
                    <strong>CONNECTION LOST</strong>
                    <span>{error}</span>
                    <button onClick={loadChallenge}>TRY AGAIN</button>
                  </div>
                ) : null}
                {phase === "RESULT" && result ? <ResultOverlay result={result} /> : null}
                {phase === "EXPLAINING" && result?.annotation ? (
                  <span className="sr-only" role="status">Chart setup: {result.annotation.label}</span>
                ) : null}
              </div>

              <div className="decision-zone">
                <div className="timer-row">
                  <span className="question">
                    {phase === "RESULT" ? "The move is locked." : phase === "EXPLAINING" ? "Read the setup." : phase === "REVEALING" ? "Watch the move." : "What happens next?"}
                  </span>
                  <span className={`timer-number ${remainingMs < 1500 && phase === "CHOOSING" ? "is-urgent" : ""}`}>
                    {phase === "CHOOSING" ? (remainingMs / 1000).toFixed(1) : "—"}
                  </span>
                </div>
                <div className="timer-track" aria-hidden="true">
                  <span style={{ transform: `scaleX(${phase === "CHOOSING" ? timerProgress : 0})` }} />
                </div>

                <div className="choice-grid">
                  <ChoiceButton
                    side="BUY"
                    disabled={phase !== "CHOOSING"}
                    selected={choice === "BUY"}
                    onChoose={submitChoice}
                  />
                  <ChoiceButton
                    side="SELL"
                    disabled={phase !== "CHOOSING"}
                    selected={choice === "SELL"}
                    onChoose={submitChoice}
                  />
                </div>
                <button
                  className={`swipe-next ${phase === "RESULT" ? "is-ready" : ""}`}
                  onClick={nextChart}
                  disabled={phase !== "RESULT"}
                >
                  <span>↑</span> SWIPE FOR NEXT
                </button>
              </div>
            </section>
          ) : null}
          {tab === "RANK" ? <RankScreen rows={leaderboard} isGuest={rankIsGuest} /> : null}
          {tab === "STATS" ? <StatsScreen stats={stats} learningReport={learningState?.report} /> : null}
          {tab === "PROFILE" ? <ProfileScreen profile={profile} /> : null}
        </div>

        {menuOpen ? (
          <div ref={menuPanelRef} className="menu-panel" role="dialog" aria-modal="true" aria-label="Tqz menu">
            <button className="menu-backdrop" onClick={closeMenu} aria-label="Close menu" />
            <div className="menu-sheet">
              <div className="menu-heading">
                <span>Tqz</span>
                <button ref={menuCloseRef} onClick={closeMenu} aria-label="Close Tqz menu">×</button>
              </div>
              <nav aria-label="Main navigation">
                {(["PLAY", "RANK", "STATS", "PROFILE"] as Tab[]).map((item, index) => (
                  <button
                    key={item}
                    className={tab === item ? "is-active" : ""}
                    onClick={() => selectTab(item)}
                    aria-current={tab === item ? "page" : undefined}
                    aria-label={item}
                  >
                    <span>0{index + 1}</span>
                    <strong>{item}</strong>
                    <i>→</i>
                  </button>
                ))}
              </nav>
            </div>
          </div>
        ) : null}
        {completionOpen && learningState ? (
          <CompletionReview
            report={learningState.report}
            busy={surveyBusy}
            submitted={completionSubmitted}
            onSubmit={submitCompletionReview}
            onContinue={() => {
              setCompletionOpen(false);
              setCompletionSubmitted(false);
              nextChart();
            }}
          />
        ) : null}
      </section>
    </main>
  );
}

function BetaGate({
  status,
  code,
  error,
  busy,
  onCodeChange,
  onSubmit,
}: {
  status: BetaStatus;
  code: string;
  error: string;
  busy: boolean;
  onCodeChange: (value: string) => void;
  onSubmit: (event: React.FormEvent) => void;
}) {
  return (
    <main className="app-stage beta-stage">
      <section className="beta-gate" aria-label="Tqz closed beta access">
        <div className="beta-brand"><span className="brand-mark"><i /><i /><i /></span><strong>Tqz</strong></div>
        {status === "CHECKING" ? (
          <div className="beta-checking" role="status"><span className="loader" /> CHECKING ACCESS</div>
        ) : (
          <form onSubmit={onSubmit}>
            <span className="beta-kicker">7-DAY LEARNING BETA</span>
            <h1>Read the chart.<br />Call the move.</h1>
            <p>Return across seven days: ten calls to measure you, thirty to train you, ten to test retention.</p>
            <label htmlFor="beta-code">INVITE CODE</label>
            <input
              id="beta-code"
              value={code}
              onChange={(event) => onCodeChange(event.target.value.toUpperCase())}
              autoComplete="one-time-code"
              autoCapitalize="characters"
              spellCheck={false}
              placeholder="TQZ-••••••••"
              disabled={busy}
            />
            {error ? <span className="gate-error" role="alert">{error}</span> : null}
            <button type="submit" disabled={busy || !code.trim()}>{busy ? "CHECKING…" : "ENTER BETA"}</button>
            <small>Invite-only · No trades · Not financial advice</small>
          </form>
        )}
      </section>
    </main>
  );
}

function ConfidenceCheck({
  eyebrow,
  title,
  detail,
  busy,
  onChoose,
}: {
  eyebrow: string;
  title: string;
  detail: string;
  busy: boolean;
  onChoose: (value: number) => void;
}) {
  return (
    <main className="app-stage beta-stage">
      <section className="confidence-card" aria-labelledby="confidence-title">
        <span>{eyebrow}</span>
        <h1 id="confidence-title">{title}</h1>
        <p>{detail}</p>
        <div role="group" aria-label="Confidence from 1 to 5">
          {[1, 2, 3, 4, 5].map((value) => (
            <button key={value} onClick={() => onChoose(value)} disabled={busy} aria-label={`Confidence ${value} of 5`}>
              <strong>{value}</strong><small>{value === 1 ? "NEW" : value === 5 ? "SHARP" : ""}</small>
            </button>
          ))}
        </div>
        <small>There is no right answer. This only anchors your before-and-after report.</small>
      </section>
    </main>
  );
}

function DailyComplete({
  progress,
  busy,
  onCheck,
}: {
  progress: LearningProgress;
  busy: boolean;
  onCheck: () => void;
}) {
  const unlock = progress.lockedUntil
    ? new Intl.DateTimeFormat(undefined, { weekday: "short", hour: "numeric", minute: "2-digit" }).format(progress.lockedUntil)
    : "tomorrow";
  return (
    <main className="app-stage beta-stage">
      <section className="daily-complete-card" aria-labelledby="daily-complete-title">
        <div className="beta-brand"><span className="brand-mark"><i /><i /><i /></span><strong>Tqz</strong></div>
        <span>DAY {progress.programDay} COMPLETE</span>
        <h1 id="daily-complete-title">Let the pattern settle.</h1>
        <p>Tqz spaces practice across seven days so the final assessment measures retention, not short-term repetition.</p>
        <div className="daily-progress">
          <div><span>TODAY</span><strong>{progress.dailyCompleted}/{progress.dailyTarget}</strong></div>
          <div><span>PROGRAM</span><strong>{progress.overallCompleted}/{progress.overallTotal}</strong></div>
        </div>
        <small>NEXT SESSION · {unlock.toUpperCase()}</small>
        <button onClick={onCheck} disabled={busy}>{busy ? "CHECKING…" : "CHECK AGAIN"}</button>
      </section>
    </main>
  );
}

function CompletionReview({
  report,
  busy,
  submitted,
  onSubmit,
  onContinue,
}: {
  report: LearningReport;
  busy: boolean;
  submitted: boolean;
  onSubmit: (payload: { confidenceAfter: number; explanationHelpfulness: number; feedbackText: string }) => void;
  onContinue: () => void;
}) {
  const [confidence, setConfidence] = useState(0);
  const [helpfulness, setHelpfulness] = useState(0);
  const [feedback, setFeedback] = useState("");
  return (
    <div className="completion-layer" role="dialog" aria-modal="true" aria-labelledby="completion-title">
      <section className="completion-card">
        {submitted ? (
          <>
            <span>YOUR RESULT</span>
            <h1 id="completion-title">50 calls complete.</h1>
            <LearningReportCard report={report} />
            <button className="completion-primary" onClick={onContinue}>CONTINUE TO FREEPLAY</button>
          </>
        ) : (
          <>
            <span>FINAL CHECK</span>
            <h1 id="completion-title">Did the chart get clearer?</h1>
            <RatingRow label="CONFIDENCE NOW" value={confidence} onChange={setConfidence} />
            <RatingRow label="EXPLANATIONS HELPED" value={helpfulness} onChange={setHelpfulness} />
            <label htmlFor="beta-feedback">ONE THING THAT FELT UNCLEAR <small>OPTIONAL</small></label>
            <textarea
              id="beta-feedback"
              value={feedback}
              onChange={(event) => setFeedback(event.target.value.slice(0, 280))}
              maxLength={280}
              placeholder="Tell us what slowed you down."
            />
            <button
              className="completion-primary"
              disabled={busy || !confidence || !helpfulness}
              onClick={() => onSubmit({ confidenceAfter: confidence, explanationHelpfulness: helpfulness, feedbackText: feedback })}
            >
              {busy ? "SAVING…" : "SEE MY REPORT"}
            </button>
          </>
        )}
      </section>
    </div>
  );
}

function RatingRow({ label, value, onChange }: { label: string; value: number; onChange: (value: number) => void }) {
  return (
    <div className="rating-row">
      <span>{label}</span>
      <div role="group" aria-label={`${label}, 1 to 5`}>
        {[1, 2, 3, 4, 5].map((item) => (
          <button
            key={item}
            className={value === item ? "is-selected" : ""}
            onClick={() => onChange(item)}
            aria-pressed={value === item}
          >{item}</button>
        ))}
      </div>
    </div>
  );
}

function ChoiceButton({
  side,
  disabled,
  selected,
  onChoose,
}: {
  side: TradeSide;
  disabled: boolean;
  selected: boolean;
  onChoose: (side: TradeSide) => void;
}) {
  return (
    <button
      className={`choice-button ${side.toLowerCase()} ${selected ? "is-selected" : ""}`}
      onClick={() => onChoose(side)}
      disabled={disabled}
      aria-label={`${side}. Keyboard shortcut ${side === "BUY" ? "B" : "S"}`}
    >
      <span className="choice-arrow">{side === "BUY" ? "↗" : "↘"}</span>
      <span><strong>{side}</strong><small>{side === "BUY" ? "GO LONG" : "GO SHORT"}</small></span>
      <kbd>{side[0]}</kbd>
    </button>
  );
}

function ResultOverlay({ result }: { result: ChallengeResult }) {
  const tone = result.outcome === "CORRECT" ? "correct" : result.outcome === "TIMEOUT" ? "timeout" : "wrong";
  const title = result.outcome === "TIMEOUT" ? "TIME'S UP" : result.outcome;
  const call = result.choice === "TIMEOUT" ? "NO CALL" : `${result.choice} CALL`;
  return (
    <div className={`result-overlay ${tone}`} role="status">
      <div className="result-symbol">{result.outcome === "CORRECT" ? "✓" : result.outcome === "TIMEOUT" ? "⌛" : "×"}</div>
      <div className="result-copy">
        <span>{result.difficulty} · {call}</span>
        <strong>{title}</strong>
      </div>
      <div className="result-metrics">
        <div><span>P&amp;L</span><strong>{result.pnlPct === null ? "—" : `${result.pnlPct > 0 ? "+" : ""}${result.pnlPct.toFixed(2)}%`}</strong></div>
        <div><span>STREAK</span><strong>◆ {result.streak}</strong></div>
        <div><span>XP</span><strong>+{result.xpAwarded}</strong></div>
      </div>
      {result.explanation ? (
        <div className="explanation-card" aria-label={`${result.explanation.label} explanation`}>
          <div><span>OBSERVED SETUP</span><strong>{result.explanation.label}</strong></div>
          <p>{result.explanation.summary}</p>
          <div className="explanation-outcome"><span>WHAT HAPPENED</span><strong>{result.explanation.outcome}</strong></div>
          <p className="directional-context">{result.explanation.directionalContext}</p>
          <details>
            <summary>SIGNAL DETAILS</summary>
            <ul>
              {result.explanation.evidence.map((item) => (
                <li key={item.name}>
                  <span>{item.name}</span><strong>{item.value}</strong><small>{item.interpretation}</small>
                </li>
              ))}
            </ul>
          </details>
          <small>{result.explanation.caution}</small>
        </div>
      ) : null}
    </div>
  );
}

function ChartSkeleton() {
  return <div className="chart-skeleton"><i /><i /><i /><i /><i /><i /><i /></div>;
}

function RankScreen({ rows, isGuest }: { rows: LeaderboardRow[]; isGuest: boolean }) {
  const podium = rows.slice(0, 3);
  return (
    <section className="panel-screen">
      <div className="screen-heading"><span>COMPETE</span><h1>Weekly rank</h1><p>XP resets every Monday at 00:00 UTC.</p></div>
      <div className="podium">
        {[podium[1], podium[0], podium[2]].map((row, index) => row ? (
          <div key={row.handle} className={`podium-player podium-${[2, 1, 3][index]}`}>
            <div className="avatar">{row.handle.slice(0, 2).toUpperCase()}</div>
            <strong>{row.handle}</strong><span>{row.weeklyXp.toLocaleString()} XP</span><i>{[2, 1, 3][index]}</i>
          </div>
        ) : null)}
      </div>
      <div className="rank-list">
        {rows.slice(3).map((row) => (
          <div className={row.isCurrentUser ? "is-you" : ""} key={`${row.rank}-${row.handle}`}>
            <span className="rank-number">{String(row.rank).padStart(2, "0")}</span>
            <span className="rank-avatar">{row.handle[0].toUpperCase()}</span>
            <strong>{row.handle}{row.isCurrentUser ? <small>YOU</small> : null}</strong>
            <span className="rank-streak">◆ {row.streak}</span>
            <b>{row.weeklyXp.toLocaleString()}</b>
          </div>
        ))}
      </div>
      {isGuest ? <div className="guest-banner"><span>◈</span><div><strong>Keep your place</strong><p>Secure your guest streak to join the weekly board.</p></div><a href="/signin-with-chatgpt?return_to=%2F">SAVE</a></div> : null}
    </section>
  );
}

function StatsScreen({ stats, learningReport }: { stats: PlayerStats; learningReport?: LearningReport }) {
  return (
    <section className="panel-screen">
      <div className="screen-heading"><span>PERFORMANCE</span><h1>Your edge</h1><p>Every call, including timeouts, shapes your accuracy.</p></div>
      <div className="accuracy-hero">
        <div className="accuracy-ring" style={{ "--accuracy": `${stats.accuracy * 3.6}deg` } as React.CSSProperties}>
          <div><strong>{stats.accuracy.toFixed(1)}<small>%</small></strong><span>ACCURACY</span></div>
        </div>
        <div className="side-split">
          <div><span className="buy-dot" /> BUY<strong>{stats.buyAccuracy.toFixed(0)}%</strong></div>
          <div><span className="sell-dot" /> SELL<strong>{stats.sellAccuracy.toFixed(0)}%</strong></div>
        </div>
      </div>
      <div className="stat-grid">
        <div><span>PLAYED</span><strong>{stats.played.toLocaleString()}</strong><small>ALL TIME</small></div>
        <div><span>BEST STREAK</span><strong>◆ {stats.longestStreak}</strong><small>PERSONAL BEST</small></div>
        <div><span>CORRECT</span><strong>{stats.correct}</strong><small>LOCKED CALLS</small></div>
        <div><span>TIMEOUTS</span><strong>{stats.timeouts}</strong><small>5 SEC LIMIT</small></div>
      </div>
      <div className="difficulty-card">
        <div className="section-label"><span>DIFFICULTY</span><span>ACC · CALLS</span></div>
        {Object.entries(stats.byDifficulty).map(([difficulty, data]) => (
          <div className="difficulty-row" key={difficulty}>
            <strong>{difficulty}</strong><span><i style={{ width: `${data.accuracy}%` }} /></span><b>{data.played ? `${data.accuracy.toFixed(0)}% · ${data.played}` : "—"}</b>
          </div>
        ))}
      </div>
      {learningReport?.complete ? <LearningReportCard report={learningReport} /> : null}
    </section>
  );
}

function LearningReportCard({ report }: { report: LearningReport }) {
  const positive = report.accuracyDelta >= 0;
  return (
    <section className="learning-report-card" aria-label="50-call learning report">
      <div><span>50-CALL REPORT</span><strong className={positive ? "is-positive" : ""}>{positive ? "+" : ""}{report.accuracyDelta.toFixed(1)}<small>pp</small></strong></div>
      <p>Accuracy change from the matched 10-call diagnostic to the 10-call assessment.</p>
      <div className="report-comparison">
        <div><span>BEFORE</span><strong>{report.diagnostic.accuracy.toFixed(0)}%</strong><small>{report.diagnostic.correct}/{report.diagnostic.played} correct</small></div>
        <i>→</i>
        <div><span>AFTER</span><strong>{report.assessment.accuracy.toFixed(0)}%</strong><small>{report.assessment.correct}/{report.assessment.played} correct</small></div>
      </div>
    </section>
  );
}

function ProfileScreen({ profile }: { profile: PlayerProfile }) {
  const progress = profile.totalXp % 1000;
  return (
    <section className="panel-screen profile-screen">
      <div className="profile-identity">
        <div className="profile-avatar"><span>{profile.handle.slice(0, 2).toUpperCase()}</span><i /></div>
        <div><span>{profile.isGuest ? "GUEST PLAYER" : "VERIFIED PLAYER"}</span><h1>@{profile.handle}</h1><p>TQZ SINCE 2026</p></div>
      </div>
      <div className="level-card">
        <div><span>CURRENT LEVEL</span><strong>LV.{profile.level}</strong></div>
        <div className="level-progress"><span><i style={{ width: `${progress / 10}%` }} /></span><small>{progress} / 1,000 XP</small></div>
      </div>
      {profile.isGuest ? (
        <a className="save-profile" href="/signin-with-chatgpt?return_to=%2F"><span>◈</span><div><strong>Secure this profile</strong><small>Keep your XP, streaks, and rank on every device.</small></div><b>→</b></a>
      ) : null}
      <div className="achievement-section">
        <div className="section-label"><span>ACHIEVEMENTS</span><span>{profile.achievements.filter((a) => a.unlocked).length}/{profile.achievements.length}</span></div>
        <div className="achievement-grid">
          {profile.achievements.map((achievement, index) => (
            <div className={achievement.unlocked ? "is-unlocked" : ""} key={achievement.name}>
              <span>{["◇", "◆", "△", "◎"][index % 4]}</span><strong>{achievement.name}</strong><small>{achievement.detail}</small>
            </div>
          ))}
        </div>
      </div>
      <div className="about-card">
        <strong>About Tqz</strong>
        <p>Real historical Binance Spot market data, normalized and anonymized for pattern practice. Not financial advice. No trades are placed.</p>
        <div><a href="https://www.tradingview.com/" target="_blank" rel="noreferrer">Charts by TradingView</a><span>•</span><a href="https://github.com/binance/binance-public-data" target="_blank" rel="noreferrer">Market data source</a></div>
      </div>
    </section>
  );
}
