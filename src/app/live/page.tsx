"use client";

import { Suspense, useEffect, useRef, useState } from "react";
import { useSession } from "next-auth/react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import AppNavbar from "@/components/AppNavbar";
import PlatformLiveRoom, { type PlatformLiveRoomHandle } from "@/components/PlatformLiveRoom";
import { LIVE_EVENT_TYPES, liveEventLabel } from "@/lib/liveEvents";

export default function LivePage() {
  return (
    <Suspense fallback={<div style={{ padding: 50, textAlign: "center", color: "var(--muted)" }}>Chargement du direct…</div>}>
      <LivePageInner />
    </Suspense>
  );
}

type LiveItem = {
  id: number;
  title: string;
  eventType?: string | null;
  description?: string | null;
  roomName?: string | null;
  replayUrl?: string | null;
  isActive: boolean;
  createdAt: string;
  likesCount?: number;
  commentsCount?: number;
  likedByMe?: boolean;
  comments?: any[];
};

function LivePageInner() {
  const { data: session, status } = useSession();
  const router = useRouter();
  const searchParams = useSearchParams();
  const roomRef = useRef<PlatformLiveRoomHandle>(null);
  const commentsEndRef = useRef<HTMLDivElement>(null);

  const [lives, setLives] = useState<LiveItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [unreadCount, setUnreadCount] = useState({ notifications: 0, messages: 0 });
  const [publishMode, setPublishMode] = useState(false);
  const [showForm, setShowForm] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [commentText, setCommentText] = useState("");
  const [replayId, setReplayId] = useState<number | null>(null);
  const [form, setForm] = useState({ title: "", eventType: "fete", description: "" });
  const [launching, setLaunching] = useState(false);

  const isAdmin = (session?.user as any)?.role === "ADMIN";

  useEffect(() => {
    if (status === "unauthenticated") router.push("/login");
  }, [status, router]);

  useEffect(() => {
    const raw = searchParams.get("replay");
    if (!raw) return;
    const id = parseInt(raw, 10);
    if (!Number.isNaN(id)) setReplayId(id);
  }, [searchParams]);

  useEffect(() => {
    if (status !== "authenticated") return;
    loadLives();
    fetch("/api/unread-count")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => d && setUnreadCount(d))
      .catch(() => null);
    const t = window.setInterval(loadLives, 12000);
    return () => window.clearInterval(t);
  }, [status]);

  useEffect(() => {
    if (isAdmin && lives.some((l) => l.isActive)) setPublishMode(true);
  }, [isAdmin, lives]);

  const active = lives.find((l) => l.isActive);
  const past = lives.filter((l) => !l.isActive).slice(0, 20);
  // Rediffusion prioritaire si demandée (même si un autre live est actif ailleurs)
  const watchingReplay = replayId
    ? lives.find((l) => l.id === replayId && l.replayUrl && !l.isActive) || null
    : null;
  const focusLive = watchingReplay || active;

  useEffect(() => {
    commentsEndRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, [focusLive?.comments?.length]);

  const loadLives = async () => {
    try {
      const res = await fetch("/api/lives");
      if (res.ok) setLives(await res.json());
    } catch {
      /* ignore */
    } finally {
      setLoading(false);
    }
  };

  const startLive = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.title.trim()) return;
    setLaunching(true);
    try {
      const res = await fetch("/api/lives", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(form),
      });
      if (res.ok) {
        setShowForm(false);
        setPublishMode(true);
        setForm({ title: "", eventType: "fete", description: "" });
        await loadLives();
      } else {
        const data = await res.json().catch(() => ({}));
        alert(data.message || "Impossible de lancer la diffusion");
      }
    } finally {
      setLaunching(false);
    }
  };

  const stopLive = async (id: number) => {
    setStopping(true);
    try {
      let replayUrl: string | null = null;
      if (publishMode && roomRef.current) {
        replayUrl = await roomRef.current.finalizeRecording();
      }
      await fetch("/api/lives", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, isActive: false, ...(replayUrl ? { replayUrl } : {}) }),
      });
      setPublishMode(false);
      await loadLives();
      if (replayUrl) alert("Diffusion arrêtée. La rediffusion est disponible.");
    } finally {
      setStopping(false);
    }
  };

  const toggleLike = async (liveId: number) => {
    const res = await fetch(`/api/lives/${liveId}/like`, { method: "POST" });
    if (!res.ok) return;
    const data = await res.json();
    setLives((prev) =>
      prev.map((l) => (l.id === liveId ? { ...l, likedByMe: data.liked, likesCount: data.count } : l))
    );
  };

  const sendComment = async (liveId: number) => {
    if (!commentText.trim()) return;
    const res = await fetch(`/api/lives/${liveId}/comment`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: commentText }),
    });
    if (!res.ok) return;
    const comment = await res.json();
    setCommentText("");
    setLives((prev) =>
      prev.map((l) =>
        l.id === liveId
          ? {
              ...l,
              comments: [...(l.comments || []), comment],
              commentsCount: (l.commentsCount || 0) + 1,
            }
          : l
      )
    );
  };

  if (status === "loading" || loading) {
    return <div style={{ padding: 50, textAlign: "center", color: "var(--muted)" }}>Chargement du direct…</div>;
  }

  const immersive = !!(watchingReplay?.replayUrl || active?.roomName);

  return (
    <div
      style={{
        minHeight: "100vh",
        background: immersive ? "#0b0f14" : "var(--bg)",
        color: immersive ? "#f8fafc" : "var(--ink)",
      }}
    >
      <AppNavbar
        userName={session?.user?.name}
        userPhoto={session?.user?.image}
        isAdmin={isAdmin}
        unreadNotifications={unreadCount.notifications}
        unreadMessages={unreadCount.messages}
        active="live"
      />

      <main style={{ maxWidth: immersive ? 1120 : 960, margin: "0 auto", padding: immersive ? "12px 12px 36px" : "18px 16px 40px" }}>
        {!immersive && (
          <div style={{ display: "flex", justifyContent: "space-between", gap: 12, alignItems: "flex-start", flexWrap: "wrap", marginBottom: 16 }}>
            <div>
              <h1 style={{ margin: 0, fontFamily: "var(--font-display)", fontSize: 30 }}>Événements en direct</h1>
              <p style={{ margin: "6px 0 0", color: "var(--muted)", maxWidth: 560, lineHeight: 1.45 }}>
                Fêtes, excursions, journées d’amitié… Regardez en HD, aimez, commentez, et revoyez les rediffusions.
              </p>
            </div>
            {isAdmin && (
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                <button type="button" onClick={() => setShowForm(true)} style={dangerBtn}>
                  Diffuser un événement
                </button>
                <Link href="/dashboard/lives" style={{ ...ghostBtn, textDecoration: "none", display: "inline-flex", alignItems: "center" }}>
                  Historique
                </Link>
              </div>
            )}
          </div>
        )}

        {watchingReplay?.replayUrl ? (
          <section style={theaterCard}>
            <div style={{ position: "relative", aspectRatio: "16 / 9", background: "#000" }}>
              <video
                src={watchingReplay.replayUrl}
                controls
                playsInline
                autoPlay
                style={{ position: "absolute", inset: 0, width: "100%", height: "100%", objectFit: "contain", background: "#000" }}
              />
              <div style={{ position: "absolute", top: 12, left: 12, display: "flex", gap: 8 }}>
                <span style={{ ...liveBadge, background: "#334155" }}>REDIF</span>
                <span style={typeBadge}>{liveEventLabel(watchingReplay.eventType)}</span>
              </div>
              <button
                type="button"
                onClick={() => {
                  setReplayId(null);
                  router.replace("/live");
                }}
                style={{ position: "absolute", top: 12, right: 12, ...ghostBtnDark }}
              >
                Fermer
              </button>
            </div>
            <LiveEngagement
              live={watchingReplay}
              commentText={commentText}
              setCommentText={setCommentText}
              onLike={() => toggleLike(watchingReplay.id)}
              onComment={() => sendComment(watchingReplay.id)}
              userPhoto={session?.user?.image}
              userName={session?.user?.name || "U"}
              commentsEndRef={commentsEndRef}
              description={watchingReplay.description}
              eventType={watchingReplay.eventType}
              heading={watchingReplay.title}
            />
          </section>
        ) : active?.roomName ? (
          <section style={theaterCard}>
            <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr)", gap: 0 }}>
              <div style={{ position: "relative" }}>
                <PlatformLiveRoom
                  ref={roomRef}
                  roomName={active.roomName}
                  displayName={session?.user?.name || "Membre"}
                  isPublisher={!!(isAdmin && publishMode)}
                  record={!!(isAdmin && publishMode)}
                  title={active.title}
                />
                {isAdmin && (
                  <div style={adminBar}>
                    <span style={{ fontSize: 13, color: "#cbd5e1" }}>{liveEventLabel(active.eventType)}</span>
                    <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                      {!publishMode && (
                        <button type="button" onClick={() => setPublishMode(true)} style={ghostBtnDark}>
                          Mode diffuseur
                        </button>
                      )}
                      <button type="button" onClick={() => stopLive(active.id)} disabled={stopping} style={dangerBtn}>
                        {stopping ? "Sauvegarde…" : "Terminer le live"}
                      </button>
                    </div>
                  </div>
                )}
              </div>

              <LiveEngagement
                live={active}
                commentText={commentText}
                setCommentText={setCommentText}
                onLike={() => toggleLike(active.id)}
                onComment={() => sendComment(active.id)}
                userPhoto={session?.user?.image}
                userName={session?.user?.name || "U"}
                commentsEndRef={commentsEndRef}
                description={active.description}
                eventType={active.eventType}
              />
            </div>
          </section>
        ) : (
          <section
            style={{
              background: "var(--bg-elevated)",
              color: "var(--ink)",
              borderRadius: 18,
              padding: "36px 24px",
              textAlign: "center",
              border: "1px solid var(--line)",
            }}
          >
            <div style={{ fontSize: 42, marginBottom: 10 }}>📡</div>
            <h2 style={{ margin: "0 0 8px", fontSize: 22, fontFamily: "var(--font-display)" }}>Aucune diffusion en cours</h2>
            <p style={{ margin: 0, color: "var(--muted)", lineHeight: 1.5, maxWidth: 420, marginInline: "auto" }}>
              Choisissez une rediffusion ci-dessous, ou attendez le prochain événement en direct.
            </p>
            {isAdmin && (
              <button type="button" onClick={() => setShowForm(true)} style={{ ...dangerBtn, marginTop: 18 }}>
                Diffuser un événement maintenant
              </button>
            )}
          </section>
        )}

        {past.length > 0 && (
          <section style={{ marginTop: 22 }}>
            <h2 style={{ margin: "0 0 12px", fontSize: 18, color: immersive ? "#e2e8f0" : "var(--ink)" }}>
              Rediffusions & événements passés
            </h2>
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fill, minmax(260px, 1fr))",
                gap: 12,
              }}
            >
              {past.map((live) => (
                <div key={live.id} style={pastCard}>
                  <div
                    style={{
                      aspectRatio: "16 / 9",
                      borderRadius: 12,
                      background: live.replayUrl
                        ? "linear-gradient(145deg,#1e293b,#0f172a)"
                        : "var(--bg-soft)",
                      display: "grid",
                      placeItems: "center",
                      marginBottom: 10,
                      position: "relative",
                      overflow: "hidden",
                    }}
                  >
                    <span style={{ fontSize: 28, opacity: 0.9 }}>{live.replayUrl ? "▶" : "🎬"}</span>
                    <span style={{ position: "absolute", top: 8, left: 8, ...typeBadge, background: "rgba(15,23,42,0.75)", color: "#fff" }}>
                      {liveEventLabel(live.eventType)}
                    </span>
                  </div>
                  <div style={{ fontWeight: 800, fontSize: 15, lineHeight: 1.3 }}>{live.title}</div>
                  <div style={{ color: immersive ? "#94a3b8" : "var(--muted)", fontSize: 12, marginTop: 4 }}>
                    {new Date(live.createdAt).toLocaleString("fr-FR", { timeZone: "Africa/Kinshasa" })} · 👍 {live.likesCount || 0} · 💬{" "}
                    {live.commentsCount || 0}
                  </div>
                  <div style={{ display: "flex", gap: 8, marginTop: 10, flexWrap: "wrap" }}>
                    <button type="button" onClick={() => toggleLike(live.id)} style={ghostBtnDark}>
                      {live.likedByMe ? "💙 Aimé" : "👍 J’aime"}
                    </button>
                    {live.replayUrl ? (
                      <button
                        type="button"
                        onClick={() => {
                          setReplayId(live.id);
                          router.replace(`/live?replay=${live.id}`);
                          window.scrollTo({ top: 0, behavior: "smooth" });
                        }}
                        style={dangerBtn}
                      >
                        Revoir
                      </button>
                    ) : (
                      <span style={{ color: immersive ? "#64748b" : "var(--muted)", fontSize: 12, alignSelf: "center" }}>Pas de vidéo</span>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}
      </main>

      {showForm && (
        <div role="dialog" aria-modal="true" onClick={() => !launching && setShowForm(false)} style={modalOverlay}>
          <form onClick={(e) => e.stopPropagation()} onSubmit={startLive} style={modalCard}>
            <h3 style={{ margin: "0 0 6px", fontFamily: "var(--font-display)" }}>Diffuser un événement</h3>
            <p style={{ margin: "0 0 14px", color: "var(--muted)", fontSize: 13 }}>
              Qualité HD (jusqu’à 1080p), enregistrement auto pour la rediffusion. Préférez le Wi‑Fi.
            </p>
            <label style={labelStyle}>Type d’événement</label>
            <select value={form.eventType} onChange={(e) => setForm({ ...form, eventType: e.target.value })} style={inputStyle} required>
              {LIVE_EVENT_TYPES.map((t) => (
                <option key={t.value} value={t.value}>
                  {t.emoji} {t.label}
                </option>
              ))}
            </select>
            <label style={labelStyle}>Titre</label>
            <input
              value={form.title}
              onChange={(e) => setForm({ ...form, title: e.target.value })}
              placeholder="Ex: Journée d’amitié à Gombe"
              required
              style={inputStyle}
            />
            <label style={labelStyle}>Description (optionnel)</label>
            <textarea
              value={form.description}
              onChange={(e) => setForm({ ...form, description: e.target.value })}
              rows={3}
              style={{ ...inputStyle, resize: "vertical" }}
            />
            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", marginTop: 8 }}>
              <button type="button" onClick={() => setShowForm(false)} disabled={launching} style={ghostBtn}>
                Annuler
              </button>
              <button type="submit" disabled={launching || !form.title.trim()} style={dangerBtn}>
                {launching ? "Lancement…" : "Lancer la diffusion"}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}

function LiveEngagement({
  live,
  commentText,
  setCommentText,
  onLike,
  onComment,
  userPhoto,
  userName,
  commentsEndRef,
  description,
  eventType,
  heading,
}: {
  live: LiveItem;
  commentText: string;
  setCommentText: (v: string) => void;
  onLike: () => void;
  onComment: () => void;
  userPhoto?: string | null;
  userName: string;
  commentsEndRef: React.RefObject<HTMLDivElement | null>;
  description?: string | null;
  eventType?: string | null;
  heading?: string;
}) {
  return (
    <div style={{ padding: "14px 16px 16px", borderTop: "1px solid rgba(255,255,255,0.08)", background: "#111827" }}>
      {(heading || description) && (
        <div style={{ marginBottom: 12 }}>
          {heading && <div style={{ fontWeight: 800, fontSize: 17, marginBottom: 4 }}>{heading}</div>}
          {eventType && <div style={{ fontSize: 12, color: "#fca5a5", marginBottom: 4 }}>{liveEventLabel(eventType)}</div>}
          {description && <p style={{ margin: 0, color: "#94a3b8", fontSize: 14, lineHeight: 1.45 }}>{description}</p>}
        </div>
      )}

      <div style={{ display: "flex", gap: 10, marginBottom: 14, alignItems: "center" }}>
        <button
          type="button"
          onClick={onLike}
          style={{
            ...pillBtn,
            background: live.likedByMe ? "rgba(59,130,246,0.25)" : "rgba(255,255,255,0.08)",
            color: live.likedByMe ? "#93c5fd" : "#e2e8f0",
          }}
        >
          {live.likedByMe ? "💙" : "👍"} {live.likesCount || 0}
        </button>
        <span style={{ ...pillBtn, cursor: "default" }}>💬 {live.commentsCount || live.comments?.length || 0}</span>
      </div>

      <div
        style={{
          display: "grid",
          gap: 8,
          maxHeight: 220,
          overflowY: "auto",
          marginBottom: 12,
          paddingRight: 4,
        }}
      >
        {(live.comments || []).length === 0 && (
          <div style={{ color: "#64748b", fontSize: 13 }}>Soyez le premier à commenter en direct…</div>
        )}
        {(live.comments || []).map((c) => (
          <div key={c.id} style={{ display: "flex", gap: 8, alignItems: "flex-start" }}>
            <Avatar src={c.user?.photo} name={c.user?.prenom || "U"} size={28} />
            <div
              style={{
                background: "rgba(255,255,255,0.06)",
                borderRadius: 14,
                padding: "8px 11px",
                flex: 1,
                border: "1px solid rgba(255,255,255,0.06)",
              }}
            >
              <strong style={{ fontSize: 13, color: "#f8fafc" }}>
                {c.user?.prenom} {c.user?.nom}
              </strong>
              <div style={{ fontSize: 14, marginTop: 2, color: "#e2e8f0", lineHeight: 1.4 }}>{c.content}</div>
            </div>
          </div>
        ))}
        <div ref={commentsEndRef} />
      </div>

      <div
        style={{
          display: "flex",
          gap: 8,
          alignItems: "center",
          position: "sticky",
          bottom: 0,
          paddingTop: 4,
          paddingBottom: "max(4px, env(safe-area-inset-bottom))",
          background: "#111827",
        }}
      >
        <Avatar src={userPhoto} name={userName} size={34} />
        <input
          value={commentText}
          onChange={(e) => setCommentText(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && onComment()}
          placeholder="Commenter…"
          style={{
            flex: 1,
            minWidth: 0,
            border: "1px solid rgba(255,255,255,0.12)",
            background: "rgba(0,0,0,0.35)",
            color: "#f8fafc",
            borderRadius: 999,
            padding: "12px 14px",
            outline: "none",
            font: "inherit",
            fontSize: 16,
          }}
        />
        <button
          type="button"
          onClick={onComment}
          disabled={!commentText.trim()}
          aria-label="Envoyer le commentaire"
          style={{
            ...dangerBtn,
            borderRadius: "50%",
            width: 48,
            height: 48,
            padding: 0,
            flexShrink: 0,
            fontSize: 20,
            opacity: commentText.trim() ? 1 : 0.55,
            boxShadow: "0 4px 14px rgba(220,38,38,0.45)",
          }}
        >
          ➤
        </button>
      </div>
    </div>
  );
}

function Avatar({ src, name, size }: { src?: string | null; name: string; size: number }) {
  if (src) return <img src={src} alt="" style={{ width: size, height: size, borderRadius: "50%", objectFit: "cover", flexShrink: 0 }} />;
  return (
    <div
      style={{
        width: size,
        height: size,
        borderRadius: "50%",
        background: "#2563eb",
        color: "#fff",
        display: "grid",
        placeItems: "center",
        fontWeight: 800,
        fontSize: size * 0.38,
        flexShrink: 0,
      }}
    >
      {(name || "U").charAt(0).toUpperCase()}
    </div>
  );
}

const theaterCard: React.CSSProperties = {
  background: "#0f172a",
  borderRadius: 18,
  overflow: "hidden",
  border: "1px solid rgba(248,113,113,0.28)",
  boxShadow: "0 20px 50px rgba(0,0,0,0.45)",
};

const pastCard: React.CSSProperties = {
  padding: 12,
  borderRadius: 14,
  background: "rgba(15,23,42,0.92)",
  border: "1px solid rgba(148,163,184,0.18)",
  color: "#f8fafc",
};

const adminBar: React.CSSProperties = {
  display: "flex",
  justifyContent: "space-between",
  alignItems: "center",
  gap: 10,
  flexWrap: "wrap",
  padding: "10px 12px",
  background: "rgba(15,23,42,0.95)",
  borderTop: "1px solid rgba(255,255,255,0.06)",
};

const liveBadge: React.CSSProperties = {
  background: "#ef4444",
  color: "#fff",
  fontWeight: 800,
  fontSize: 11,
  letterSpacing: "0.06em",
  padding: "4px 9px",
  borderRadius: 999,
};

const typeBadge: React.CSSProperties = {
  background: "rgba(255,255,255,0.1)",
  color: "#e2e8f0",
  fontWeight: 700,
  fontSize: 12,
  padding: "4px 9px",
  borderRadius: 999,
};

const dangerBtn: React.CSSProperties = {
  border: "none",
  background: "#dc2626",
  color: "#fff",
  fontWeight: 700,
  padding: "10px 14px",
  borderRadius: 10,
  cursor: "pointer",
  fontSize: 14,
};

const ghostBtn: React.CSSProperties = {
  border: "1px solid var(--line-2)",
  background: "transparent",
  color: "var(--ink)",
  fontWeight: 700,
  padding: "10px 14px",
  borderRadius: 10,
  cursor: "pointer",
  fontSize: 14,
};

const ghostBtnDark: React.CSSProperties = {
  border: "1px solid rgba(255,255,255,0.14)",
  background: "rgba(255,255,255,0.06)",
  color: "#e2e8f0",
  fontWeight: 700,
  padding: "8px 12px",
  borderRadius: 10,
  cursor: "pointer",
  fontSize: 13,
};

const pillBtn: React.CSSProperties = {
  border: "none",
  borderRadius: 999,
  padding: "8px 14px",
  fontWeight: 700,
  fontSize: 14,
  cursor: "pointer",
  color: "#e2e8f0",
  background: "rgba(255,255,255,0.08)",
};

const labelStyle: React.CSSProperties = {
  display: "block",
  fontSize: 12,
  fontWeight: 700,
  color: "var(--muted)",
  marginBottom: 6,
  marginTop: 10,
};

const inputStyle: React.CSSProperties = {
  width: "100%",
  padding: "10px 12px",
  borderRadius: 10,
  border: "1px solid var(--line-2)",
  background: "var(--bg-elevated)",
  color: "var(--ink)",
  font: "inherit",
  boxSizing: "border-box",
};

const modalOverlay: React.CSSProperties = {
  position: "fixed",
  inset: 0,
  background: "rgba(0,0,0,0.55)",
  zIndex: 1300,
  display: "grid",
  placeItems: "center",
  padding: 16,
};

const modalCard: React.CSSProperties = {
  width: "min(440px, 100%)",
  background: "var(--bg-elevated)",
  color: "var(--ink)",
  borderRadius: 16,
  padding: 20,
  border: "1px solid var(--line)",
};
