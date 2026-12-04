"use client";

import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from "react";
import { uploadMediaFile } from "@/lib/clientUpload";

export type PlatformLiveRoomHandle = {
  finalizeRecording: () => Promise<string | null>;
};

type Props = {
  roomName: string;
  displayName: string;
  isPublisher?: boolean;
  height?: number | string;
  record?: boolean;
  title?: string;
  /** Diffuseur : quelqu’un vient de rejoindre */
  onViewerJoin?: (info: { name: string }) => void;
  /** Double-tap / cœur (likes type TikTok) */
  onLikePulse?: () => void;
};

type PeerInstance = {
  id: string;
  destroy: () => void;
  on: (event: string, cb: (...args: any[]) => void) => void;
  call: (id: string, stream: MediaStream, opts?: object) => any;
};

declare global {
  interface Window {
    Peer?: new (id?: string, opts?: object) => PeerInstance;
  }
}

const ICE_CONFIG = {
  iceServers: [
    { urls: "stun:stun.l.google.com:19302" },
    { urls: "stun:stun1.l.google.com:19302" },
    { urls: "stun:global.stun.twilio.com:3478" },
  ],
};

function loadPeerScript(): Promise<void> {
  if (typeof window === "undefined") return Promise.resolve();
  if (window.Peer) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const existing = document.querySelector('script[data-peerjs="1"]') as HTMLScriptElement | null;
    if (existing) {
      existing.addEventListener("load", () => resolve());
      existing.addEventListener("error", () => reject(new Error("PeerJS indisponible")));
      return;
    }
    const script = document.createElement("script");
    script.src = "https://unpkg.com/peerjs@1.5.4/dist/peerjs.min.js";
    script.async = true;
    script.dataset.peerjs = "1";
    script.onload = () => resolve();
    script.onerror = () => reject(new Error("Impossible de charger la diffusion"));
    document.body.appendChild(script);
  });
}

const AUDIO_CONSTRAINTS: MediaTrackConstraints = {
  echoCancellation: true,
  noiseSuppression: true,
  autoGainControl: true,
  channelCount: 1,
};

function tagMotionTrack(stream: MediaStream) {
  const track = stream.getVideoTracks()[0];
  if (track) {
    try {
      (track as any).contentHint = "motion";
    } catch {
      /* ignore */
    }
  }
  return stream;
}

async function pickCameraDeviceId(facingMode: "environment" | "user") {
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    const cams = devices.filter((d) => d.kind === "videoinput" && d.deviceId);
    if (!cams.length) return null;
    const preferFront = facingMode === "user";
    const byLabel = cams.find((d) => {
      const label = (d.label || "").toLowerCase();
      if (preferFront) {
        return (
          label.includes("front") ||
          label.includes("user") ||
          label.includes("facing") ||
          label.includes("avant") ||
          label.includes("face")
        );
      }
      return (
        label.includes("back") ||
        label.includes("rear") ||
        label.includes("environment") ||
        label.includes("arrière") ||
        label.includes("arriere") ||
        label.includes("world")
      );
    });
    if (byLabel) return byLabel.deviceId;
    // Heuristique : souvent index 0 = front, dernier = back (Android)
    if (cams.length >= 2) return preferFront ? cams[0].deviceId : cams[cams.length - 1].deviceId;
    return cams[0].deviceId;
  } catch {
    return null;
  }
}

/** Ouvre vraiment la caméra avant OU arrière (pas un miroir). */
async function getBroadcastStream(facingMode: "environment" | "user") {
  const deviceId = await pickCameraDeviceId(facingMode);

  const attempts: MediaStreamConstraints[] = [];
  if (deviceId) {
    attempts.push({
      audio: AUDIO_CONSTRAINTS,
      video: {
        deviceId: { exact: deviceId },
        width: { ideal: 1280 },
        height: { ideal: 720 },
        frameRate: { ideal: 30 },
      },
    });
  }
  attempts.push(
    {
      audio: AUDIO_CONSTRAINTS,
      video: {
        facingMode: { exact: facingMode },
        width: { ideal: 1280 },
        height: { ideal: 720 },
        frameRate: { ideal: 30 },
      },
    },
    {
      audio: AUDIO_CONSTRAINTS,
      video: {
        facingMode: { ideal: facingMode },
        width: { ideal: 1280 },
        height: { ideal: 720 },
      },
    },
    {
      audio: AUDIO_CONSTRAINTS,
      video: { facingMode },
    }
  );

  let lastError: unknown;
  for (const constraints of attempts) {
    try {
      const stream = await navigator.mediaDevices.getUserMedia(constraints);
      return tagMotionTrack(stream);
    } catch (e) {
      lastError = e;
    }
  }
  throw lastError || new Error("Caméra indisponible");
}

async function boostSenderBitrate(call: any) {
  try {
    const pc: RTCPeerConnection | undefined = call?.peerConnection;
    if (!pc?.getSenders) return;
    for (const sender of pc.getSenders()) {
      if (sender.track?.kind !== "video") continue;
      const params = sender.getParameters();
      if (!params.encodings || !params.encodings.length) params.encodings = [{}];
      params.encodings = params.encodings.map((enc) => ({
        ...enc,
        maxBitrate: 2_800_000,
        maxFramerate: 30,
        scaleResolutionDownBy: 1,
      }));
      await sender.setParameters(params);
    }
  } catch {
    /* ignore */
  }
}

function pickRecorderMime() {
  const candidates = ["video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus", "video/webm", "video/mp4"];
  for (const c of candidates) {
    if (typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(c)) return c;
  }
  return "";
}

const PlatformLiveRoom = forwardRef<PlatformLiveRoomHandle, Props>(function PlatformLiveRoom(
  { roomName, displayName, isPublisher = false, height, record = true, title, onViewerJoin, onLikePulse },
  ref
) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const peerRef = useRef<PeerInstance | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const callsRef = useRef<any[]>([]);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const switchingRef = useRef(false);
  const lastTapRef = useRef(0);
  const onViewerJoinRef = useRef(onViewerJoin);
  const onLikePulseRef = useRef(onLikePulse);
  onViewerJoinRef.current = onViewerJoin;
  onLikePulseRef.current = onLikePulse;

  const [error, setError] = useState("");
  const [ready, setReady] = useState(false);
  const [facing, setFacing] = useState<"environment" | "user">("environment");
  const [micOn, setMicOn] = useState(true);
  const [camOn, setCamOn] = useState(true);
  const [viewers, setViewers] = useState(0);
  const [recStatus, setRecStatus] = useState("");
  const [elapsed, setElapsed] = useState(0);
  const [switching, setSwitching] = useState(false);
  const [status, setStatus] = useState(isPublisher ? "Préparation de la caméra…" : "Connexion à la diffusion…");
  const startedAt = useRef<number>(Date.now());

  const stopStream = () => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
  };

  const startRecording = (stream: MediaStream) => {
    if (!record || !isPublisher || typeof MediaRecorder === "undefined") return;
    try {
      chunksRef.current = [];
      const mime = pickRecorderMime();
      const opts: MediaRecorderOptions = {
        videoBitsPerSecond: 2_500_000,
        audioBitsPerSecond: 128_000,
      };
      if (mime) opts.mimeType = mime;
      const recorder = new MediaRecorder(stream, opts);
      recorderRef.current = recorder;
      recorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) chunksRef.current.push(e.data);
      };
      recorder.start(3000);
      setRecStatus("REC");
    } catch {
      setRecStatus("");
    }
  };

  const attachLocal = useCallback((stream: MediaStream) => {
    streamRef.current = stream;
    if (videoRef.current) {
      videoRef.current.srcObject = stream;
      videoRef.current.muted = true;
      videoRef.current.playsInline = true;
      // Pas de miroir : on veut voir le vrai flux caméra
      videoRef.current.style.transform = "none";
      videoRef.current.play().catch(() => null);
    }
  }, []);

  const replaceOutgoingTracks = (stream: MediaStream) => {
    const videoTrack = stream.getVideoTracks()[0];
    const audioTrack = stream.getAudioTracks()[0];
    callsRef.current.forEach((call) => {
      try {
        const senders = call.peerConnection?.getSenders?.() || [];
        senders.forEach((sender: RTCRtpSender) => {
          if (sender.track?.kind === "video" && videoTrack) sender.replaceTrack(videoTrack);
          if (sender.track?.kind === "audio" && audioTrack) sender.replaceTrack(audioTrack);
        });
        boostSenderBitrate(call);
      } catch {
        /* ignore */
      }
    });
  };

  useImperativeHandle(ref, () => ({
    async finalizeRecording() {
      const recorder = recorderRef.current;
      if (!recorder || recorder.state === "inactive") {
        if (!chunksRef.current.length) return null;
      } else {
        await new Promise<void>((resolve) => {
          recorder.onstop = () => resolve();
          try {
            recorder.stop();
          } catch {
            resolve();
          }
        });
      }
      recorderRef.current = null;
      setRecStatus("Envoi…");

      const mime = chunksRef.current[0]?.type || "video/webm";
      const blob = new Blob(chunksRef.current, { type: mime });
      chunksRef.current = [];
      if (blob.size < 1000) {
        setRecStatus("");
        return null;
      }

      const ext = mime.includes("mp4") ? "mp4" : "webm";
      const file = new File([blob], `rediffusion-lectorat-${Date.now()}.${ext}`, { type: mime });
      try {
        const uploaded = await uploadMediaFile(file, "post");
        setRecStatus("OK");
        return uploaded.url;
      } catch (e: any) {
        setRecStatus("");
        console.error(e);
        return null;
      }
    },
  }));

  useEffect(() => {
    if (!ready) return;
    startedAt.current = Date.now();
    const t = window.setInterval(() => {
      setElapsed(Math.floor((Date.now() - startedAt.current) / 1000));
    }, 1000);
    return () => window.clearInterval(t);
  }, [ready]);

  useEffect(() => {
    let cancelled = false;
    let reconnectTimer: number | undefined;

    (async () => {
      try {
        setError("");
        setReady(false);
        await loadPeerScript();
        if (cancelled || !window.Peer) return;

        if (isPublisher) {
          setStatus("Ouverture de la caméra arrière…");
          // Demande d’accès une fois pour obtenir les labels des devices
          try {
            const warm = await navigator.mediaDevices.getUserMedia({ audio: true, video: true });
            warm.getTracks().forEach((t) => t.stop());
          } catch {
            /* ignore */
          }
          const stream = await getBroadcastStream("environment");
          if (cancelled) {
            stream.getTracks().forEach((t) => t.stop());
            return;
          }
          attachLocal(stream);
          startRecording(stream);
          setFacing("environment");
          setStatus("Vous êtes en direct · caméra arrière");

          const peer = new window.Peer(roomName, { debug: 0, config: ICE_CONFIG });
          peerRef.current = peer;

          peer.on("open", () => {
            if (!cancelled) setReady(true);
          });

          peer.on("error", (err: any) => {
            const msg = String(err?.type || err?.message || err);
            if (msg.includes("unavailable-id") || msg.includes("ID is taken")) {
              setReady(true);
              return;
            }
            if (!cancelled) setError(`Diffusion : ${msg}`);
          });

          peer.on("call", (call: any) => {
            const current = streamRef.current;
            if (!current) return;
            call.answer(current);
            callsRef.current.push(call);
            setViewers((v) => v + 1);
            const name = String(call.metadata?.name || call.metadata?.displayName || "Un membre");
            onViewerJoinRef.current?.({ name });
            window.setTimeout(() => boostSenderBitrate(call), 800);
            call.on("close", () => {
              callsRef.current = callsRef.current.filter((c) => c !== call);
              setViewers((v) => Math.max(0, v - 1));
            });
            call.on("error", () => {
              callsRef.current = callsRef.current.filter((c) => c !== call);
            });
          });
        } else {
          setStatus("Connexion à l’événement…");
          const peer = new window.Peer(undefined, { debug: 0, config: ICE_CONFIG });
          peerRef.current = peer;

          const tryWatch = () => {
            if (cancelled) return;
            const empty = new MediaStream();
            const call = peer.call(roomName, empty, {
              metadata: { name: displayName, displayName },
            });
            if (!call) {
              setError("Impossible de rejoindre la diffusion. Réessayez.");
              return;
            }
            call.on("stream", (remote: MediaStream) => {
              if (cancelled) return;
              if (videoRef.current) {
                videoRef.current.srcObject = remote;
                videoRef.current.muted = false;
                videoRef.current.playsInline = true;
                videoRef.current.style.transform = "none";
                videoRef.current.play().catch(() => null);
              }
              setReady(true);
              setStatus("En direct");
            });
            call.on("error", () => {
              if (!cancelled) {
                setStatus("En attente du diffuseur…");
                reconnectTimer = window.setTimeout(tryWatch, 2500);
              }
            });
            call.on("close", () => {
              if (!cancelled) {
                setReady(false);
                setStatus("Diffusion interrompue — reconnexion…");
                reconnectTimer = window.setTimeout(tryWatch, 2000);
              }
            });
          };

          peer.on("open", () => tryWatch());
          peer.on("error", (err: any) => {
            if (!cancelled) setError(String(err?.type || err?.message || "Erreur spectateur"));
          });
        }
      } catch (e: any) {
        if (!cancelled) {
          setError(
            e?.name === "NotAllowedError"
              ? "Autorisez la caméra et le micro dans les paramètres du téléphone."
              : e?.message || "Caméra indisponible"
          );
        }
      }
    })();

    return () => {
      cancelled = true;
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
      try {
        if (recorderRef.current && recorderRef.current.state !== "inactive") recorderRef.current.stop();
      } catch {
        /* ignore */
      }
      callsRef.current.forEach((c) => {
        try {
          c.close();
        } catch {
          /* ignore */
        }
      });
      callsRef.current = [];
      peerRef.current?.destroy();
      peerRef.current = null;
      stopStream();
    };
  }, [roomName, isPublisher, attachLocal, record, displayName]);

  /** Vrai changement avant ↔ arrière (stop total + nouvelle caméra). */
  const switchCamera = async () => {
    if (!isPublisher || switchingRef.current) return;
    switchingRef.current = true;
    setSwitching(true);
    setError("");

    const next: "environment" | "user" = facing === "environment" ? "user" : "environment";
    const label = next === "user" ? "avant (selfie)" : "arrière";
    setStatus(`Changement vers caméra ${label}…`);

    const wasRecording =
      !!recorderRef.current && recorderRef.current.state !== "inactive" && record;

    try {
      // 1) Couper complètement l’ancien flux (obligatoire sur beaucoup de téléphones)
      try {
        if (recorderRef.current && recorderRef.current.state !== "inactive") {
          recorderRef.current.stop();
        }
      } catch {
        /* ignore */
      }
      recorderRef.current = null;

      const old = streamRef.current;
      old?.getTracks().forEach((t) => {
        try {
          t.stop();
        } catch {
          /* ignore */
        }
      });
      streamRef.current = null;
      if (videoRef.current) videoRef.current.srcObject = null;

      // 2) Laisse le matériel libérer la caméra
      await new Promise((r) => setTimeout(r, 350));

      // 3) Ouvre l’autre caméra
      const fresh = await getBroadcastStream(next);
      attachLocal(fresh);
      replaceOutgoingTracks(fresh);

      if (wasRecording) startRecording(fresh);

      setFacing(next);
      setCamOn(true);
      setMicOn(true);
      setStatus(next === "user" ? "Vous êtes en direct · caméra avant" : "Vous êtes en direct · caméra arrière");
    } catch (e: any) {
      console.error(e);
      setError(
        `Impossible d’ouvrir la caméra ${label}. Fermez les autres apps caméra, autorisez l’accès, puis réessayez.`
      );
      // Tentative de recovery avec l’ancienne orientation
      try {
        const fallback = await getBroadcastStream(facing);
        attachLocal(fallback);
        replaceOutgoingTracks(fallback);
        if (wasRecording) startRecording(fallback);
        setStatus("Diffusion en cours");
      } catch {
        /* leave error */
      }
    } finally {
      switchingRef.current = false;
      setSwitching(false);
    }
  };

  const toggleMic = () => {
    const track = streamRef.current?.getAudioTracks()[0];
    if (!track) return;
    track.enabled = !track.enabled;
    setMicOn(track.enabled);
  };

  const toggleCam = () => {
    const track = streamRef.current?.getVideoTracks()[0];
    if (!track) return;
    track.enabled = !track.enabled;
    setCamOn(track.enabled);
  };

  const handleVideoTap = () => {
    const now = Date.now();
    if (now - lastTapRef.current < 280) {
      lastTapRef.current = 0;
      onLikePulseRef.current?.();
    } else {
      lastTapRef.current = now;
    }
  };

  const formatTime = (s: number) => {
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = s % 60;
    if (h > 0) return `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
    return `${m}:${String(sec).padStart(2, "0")}`;
  };

  return (
    <div className="live-stage" style={{ position: "relative", background: "#000", overflow: "hidden", width: "100%" }}>
      <div
        style={{
          position: "relative",
          width: "100%",
          aspectRatio: "16 / 9",
          background: "#000",
          minHeight: typeof height === "number" ? height : 280,
        }}
        onClick={handleVideoTap}
        onDoubleClick={(e) => {
          e.preventDefault();
          onLikePulseRef.current?.();
        }}
      >
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted={isPublisher}
          controls={false}
          style={{
            position: "absolute",
            inset: 0,
            width: "100%",
            height: "100%",
            objectFit: "cover",
            background: "#000",
            display: "block",
            transform: "none",
          }}
        />

        <div
          style={{
            pointerEvents: "none",
            position: "absolute",
            inset: 0,
            background: "linear-gradient(180deg, rgba(0,0,0,0.55) 0%, transparent 28%, transparent 62%, rgba(0,0,0,0.72) 100%)",
          }}
        />

        <div
          style={{
            position: "absolute",
            top: 0,
            left: 0,
            right: 0,
            padding: "12px 14px",
            display: "flex",
            alignItems: "flex-start",
            justifyContent: "space-between",
            gap: 10,
            zIndex: 2,
            pointerEvents: "none",
          }}
        >
          <div style={{ minWidth: 0, flex: 1 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", marginBottom: title ? 6 : 0 }}>
              <span className="live-pulse-badge">● EN DIRECT</span>
              {ready && <span style={chip}>{formatTime(elapsed)}</span>}
              {(isPublisher || ready) && <span style={chip}>👁 {viewers}</span>}
              {isPublisher && <span style={chip}>{facing === "user" ? "🤳 Avant" : "📷 Arrière"}</span>}
              {isPublisher && recStatus && (
                <span style={{ ...chip, background: "rgba(220,38,38,0.9)" }}>⏺ {recStatus}</span>
              )}
            </div>
            {title && (
              <div
                style={{
                  color: "#fff",
                  fontWeight: 800,
                  fontSize: 15,
                  lineHeight: 1.3,
                  textShadow: "0 1px 8px rgba(0,0,0,0.6)",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
              >
                {title}
              </div>
            )}
          </div>
        </div>

        {!ready && !error && (
          <div
            style={{
              position: "absolute",
              inset: 0,
              display: "grid",
              placeItems: "center",
              color: "#e2e8f0",
              background: "rgba(0,0,0,0.55)",
              padding: 20,
              textAlign: "center",
              zIndex: 3,
            }}
          >
            <div>
              <div
                style={{
                  width: 44,
                  height: 44,
                  borderRadius: "50%",
                  border: "3px solid rgba(255,255,255,0.25)",
                  borderTopColor: "#f87171",
                  margin: "0 auto 14px",
                  animation: "live-spin 0.9s linear infinite",
                }}
              />
              <div style={{ fontWeight: 700 }}>{status}</div>
            </div>
          </div>
        )}

        {error && (
          <div style={{ position: "absolute", inset: 0, display: "grid", placeItems: "center", padding: 24, background: "rgba(0,0,0,0.82)", zIndex: 3 }}>
            <div style={{ color: "#fecaca", textAlign: "center", maxWidth: 340 }}>
              <div style={{ fontSize: 28, marginBottom: 8 }}>⚠️</div>
              {error}
              <button
                type="button"
                onClick={() => setError("")}
                style={{
                  marginTop: 14,
                  border: "none",
                  background: "rgba(255,255,255,0.15)",
                  color: "#fff",
                  fontWeight: 700,
                  padding: "10px 14px",
                  borderRadius: 10,
                  cursor: "pointer",
                }}
              >
                Fermer
              </button>
            </div>
          </div>
        )}

        {isPublisher && ready && (
          <div
            style={{
              position: "absolute",
              left: 0,
              right: 0,
              bottom: 0,
              padding: "14px 12px 16px",
              display: "flex",
              gap: 10,
              justifyContent: "center",
              alignItems: "center",
              flexWrap: "wrap",
              zIndex: 2,
            }}
          >
            <RoundCtrl
              onClick={switchCamera}
              disabled={switching}
              label={facing === "environment" ? "Passer en caméra avant" : "Passer en caméra arrière"}
              icon={switching ? "…" : facing === "environment" ? "🤳" : "📷"}
            />
            <RoundCtrl onClick={toggleMic} label={micOn ? "Micro" : "Muet"} icon={micOn ? "🎤" : "🔇"} active={!micOn} />
            <RoundCtrl onClick={toggleCam} label={camOn ? "Caméra" : "Off"} icon={camOn ? "📹" : "🚫"} active={!camOn} />
          </div>
        )}

        {!isPublisher && ready && (
          <div style={{ position: "absolute", right: 12, bottom: 18, zIndex: 2, display: "grid", gap: 10, justifyItems: "center" }}>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onLikePulseRef.current?.();
              }}
              aria-label="Aimer"
              style={{
                width: 54,
                height: 54,
                borderRadius: "50%",
                border: "none",
                background: "rgba(15,23,42,0.55)",
                color: "#fff",
                fontSize: 26,
                cursor: "pointer",
                boxShadow: "0 4px 16px rgba(0,0,0,0.35)",
              }}
            >
              ❤️
            </button>
            <div style={{ color: "#fff", fontSize: 11, fontWeight: 700, textShadow: "0 1px 4px #000" }}>Double-tap</div>
          </div>
        )}
      </div>

      <style>{`
        @keyframes live-spin { to { transform: rotate(360deg); } }
        @keyframes live-pulse {
          0%, 100% { box-shadow: 0 0 0 0 rgba(239,68,68,0.55); }
          50% { box-shadow: 0 0 0 8px rgba(239,68,68,0); }
        }
        .live-pulse-badge {
          display: inline-flex;
          align-items: center;
          gap: 4px;
          background: #ef4444;
          color: #fff;
          font-weight: 800;
          font-size: 11px;
          letter-spacing: 0.06em;
          padding: 5px 10px;
          border-radius: 999px;
          animation: live-pulse 1.6s ease-out infinite;
        }
      `}</style>
    </div>
  );
});

function RoundCtrl({
  onClick,
  label,
  icon,
  active,
  disabled,
}: {
  onClick: () => void;
  label: string;
  icon: string;
  active?: boolean;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      title={label}
      disabled={disabled}
      aria-label={label}
      style={{
        border: "none",
        background: active ? "rgba(239,68,68,0.92)" : "rgba(15,23,42,0.72)",
        color: "#fff",
        width: 54,
        height: 54,
        borderRadius: "50%",
        cursor: disabled ? "wait" : "pointer",
        display: "grid",
        placeItems: "center",
        fontSize: 20,
        backdropFilter: "blur(8px)",
        boxShadow: "0 4px 16px rgba(0,0,0,0.35)",
        opacity: disabled ? 0.6 : 1,
      }}
    >
      <span aria-hidden>{icon}</span>
    </button>
  );
}

const chip: React.CSSProperties = {
  display: "inline-flex",
  alignItems: "center",
  gap: 4,
  background: "rgba(15,23,42,0.65)",
  color: "#fff",
  fontWeight: 700,
  fontSize: 12,
  padding: "5px 9px",
  borderRadius: 999,
  backdropFilter: "blur(6px)",
};

export default PlatformLiveRoom;
