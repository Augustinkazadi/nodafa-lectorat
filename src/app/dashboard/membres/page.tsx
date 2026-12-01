"use client";

import { useEffect, useMemo, useState } from "react";
import { useSession } from "next-auth/react";
import AdminShell from "@/components/AdminShell";

function generateTempPassword() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
  let out = "";
  for (let i = 0; i < 10; i++) out += chars[Math.floor(Math.random() * chars.length)];
  return out;
}

export default function AdminMembresPage() {
  const { data: session } = useSession();
  const myId = parseInt((session?.user as any)?.id || "0", 10);

  const [users, setUsers] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("");
  const [busyId, setBusyId] = useState<number | null>(null);
  const [pwdModal, setPwdModal] = useState<{
    user: any;
    password: string;
    restoreAccess: boolean;
    done?: boolean;
  } | null>(null);

  const load = async () => {
    const res = await fetch("/api/admin/users");
    if (res.ok) setUsers(await res.json());
    setLoading(false);
  };

  useEffect(() => {
    load();
  }, []);

  const filtered = useMemo(() => {
    const s = q.trim().toLowerCase();
    if (!s) return users;
    return users.filter(
      (u) =>
        `${u.prenom} ${u.nom}`.toLowerCase().includes(s) ||
        u.email.toLowerCase().includes(s) ||
        String(u.role || "").toLowerCase().includes(s)
    );
  }, [users, q]);

  const updateUser = async (userId: number, payload: any, successMsg?: string) => {
    setBusyId(userId);
    setStatus("Mise à jour...");
    try {
      const res = await fetch("/api/admin/users", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId, ...payload }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setStatus("❌ " + (data.message || "Erreur"));
        return null;
      }
      setStatus(successMsg || "✅ Mis à jour");
      await load();
      return data;
    } finally {
      setBusyId(null);
    }
  };

  const changeRole = async (u: any, role: string) => {
    if (role === u.role) return;
    if (u.id === myId && role !== "ADMIN") {
      setStatus("❌ Vous ne pouvez pas retirer votre propre rôle admin");
      return;
    }
    const labels: Record<string, string> = {
      ADMIN: "administrateur",
      LECTEUR: "lecteur",
      VISITEUR: "visiteur",
    };
    if (!confirm(`Changer le rôle de ${u.prenom} ${u.nom} en ${labels[role] || role} ?`)) {
      return;
    }
    await updateUser(u.id, { role }, `✅ ${u.prenom} est maintenant ${labels[role] || role}`);
  };

  const openPasswordModal = (u: any, restoreAccess = false) => {
    setPwdModal({
      user: u,
      password: generateTempPassword(),
      restoreAccess: restoreAccess || !u.isActive,
      done: false,
    });
  };

  const submitPasswordReset = async () => {
    if (!pwdModal) return;
    const pwd = pwdModal.password.trim();
    if (pwd.length < 6) {
      setStatus("❌ Mot de passe trop court (min. 6 caractères)");
      return;
    }
    const data = await updateUser(
      pwdModal.user.id,
      {
        password: pwd,
        restoreAccess: pwdModal.restoreAccess,
      },
      pwdModal.restoreAccess
        ? `✅ Accès restauré et mot de passe mis à jour pour ${pwdModal.user.prenom}`
        : `✅ Mot de passe réinitialisé pour ${pwdModal.user.prenom}`
    );
    if (data) {
      setPwdModal({ ...pwdModal, done: true });
    }
  };

  const copyPassword = async () => {
    if (!pwdModal?.password) return;
    try {
      await navigator.clipboard.writeText(pwdModal.password);
      setStatus("✅ Mot de passe temporaire copié");
    } catch {
      setStatus("⚠️ Copiez le mot de passe manuellement");
    }
  };

  return (
    <AdminShell>
      <h1 style={{ margin: "0 0 8px", fontFamily: "var(--font-display)", fontSize: 30 }}>Membres</h1>
      <p style={{ margin: "0 0 16px", color: "var(--muted)" }}>
        Gérez les rôles, l&apos;accès et les mots de passe (réinitialisation si oubli).
      </p>

      <div className="admin-panel">
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Rechercher un membre (nom, email)..."
          style={{ width: "100%", padding: "12px 14px", borderRadius: 12, border: "1px solid var(--line)", marginBottom: 12 }}
        />
        {status && <p style={{ fontWeight: 700 }}>{status}</p>}

        {loading ? (
          <p>Chargement...</p>
        ) : (
          <div className="admin-table-wrap">
            <table className="admin-table">
              <thead>
                <tr>
                  <th>Membre</th>
                  <th>Contact</th>
                  <th>Rôle</th>
                  <th>Présence</th>
                  <th>Compte</th>
                  <th>Mot de passe</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((u) => {
                  const busy = busyId === u.id;
                  const role = ["ADMIN", "LECTEUR", "VISITEUR"].includes(u.role) ? u.role : "LECTEUR";
                  return (
                    <tr key={u.id} style={{ background: role === "ADMIN" ? "#f8fbff" : undefined }}>
                      <td>
                        <strong>
                          {u.prenom} {u.nom}
                        </strong>
                        <div style={{ color: "var(--muted)", fontSize: 12 }}>
                          {u.dateNaissance ? `Né(e) le ${new Date(u.dateNaissance).toLocaleDateString("fr-FR")}` : "—"}
                        </div>
                      </td>
                      <td>
                        <div>{u.email}</div>
                        <div style={{ color: "var(--muted)", fontSize: 12 }}>{u.telephone || "Pas de téléphone"}</div>
                      </td>
                      <td>
                        <select
                          value={role}
                          disabled={busy || (u.id === myId && role === "ADMIN")}
                          onChange={(e) => changeRole(u, e.target.value)}
                          title={u.id === myId ? "Vous ne pouvez pas retirer votre propre rôle admin" : "Changer le rôle"}
                          style={{
                            padding: "8px 10px",
                            borderRadius: 8,
                            border: "1px solid var(--line)",
                            background: "var(--bg-elevated)",
                            minWidth: 120,
                          }}
                        >
                          <option value="ADMIN">Admin</option>
                          <option value="LECTEUR">Lecteur</option>
                          <option value="VISITEUR">Visiteur</option>
                        </select>
                      </td>
                      <td>
                        <span className={`admin-chip ${u.online ? "admin-chip--ok" : "admin-chip--off"}`}>
                          {u.online ? "En ligne" : "Hors ligne"}
                        </span>
                      </td>
                      <td>
                        <div className="admin-actions">
                          <span className={`admin-chip ${u.isActive ? "admin-chip--ok" : "admin-chip--off"}`}>
                            {u.isActive ? "Actif" : "Désactivé"}
                          </span>
                          <button
                            type="button"
                            className="nodafa-btn nodafa-btn-ghost"
                            style={{ padding: "8px 12px" }}
                            disabled={busy || u.id === myId}
                            onClick={() =>
                              updateUser(
                                u.id,
                                { isActive: !u.isActive },
                                u.isActive ? "✅ Compte désactivé" : "✅ Compte réactivé"
                              )
                            }
                          >
                            {u.isActive ? "Désactiver" : "Réactiver"}
                          </button>
                        </div>
                      </td>
                      <td>
                        <div className="admin-actions" style={{ flexDirection: "column", alignItems: "stretch", gap: 6 }}>
                          <button
                            type="button"
                            className="nodafa-btn nodafa-btn-ghost"
                            style={{ padding: "8px 12px" }}
                            disabled={busy}
                            onClick={() => openPasswordModal(u, false)}
                            title="Définir un nouveau mot de passe temporaire"
                          >
                            Réinit. MDP
                          </button>
                          {!u.isActive && (
                            <button
                              type="button"
                              className="nodafa-btn nodafa-btn-primary"
                              style={{ padding: "8px 12px", background: "#0f766e" }}
                              disabled={busy}
                              onClick={() => openPasswordModal(u, true)}
                              title="Réactiver le compte et définir un nouveau mot de passe"
                            >
                              Restaurer accès
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {!loading && filtered.length === 0 && <p>Aucun membre trouvé.</p>}
      </div>

      {pwdModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Réinitialiser le mot de passe"
          onClick={() => !busyId && setPwdModal(null)}
          style={{
            position: "fixed",
            inset: 0,
            zIndex: 400,
            background: "rgba(15,23,42,0.55)",
            display: "grid",
            placeItems: "center",
            padding: 16,
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              width: "min(440px, 100%)",
              background: "var(--bg-elevated)",
              color: "var(--ink)",
              borderRadius: 16,
              border: "1px solid var(--line)",
              boxShadow: "0 20px 50px rgba(15,23,42,0.28)",
              padding: 20,
            }}
          >
            <h3 style={{ margin: "0 0 6px", fontFamily: "var(--font-display)" }}>
              {pwdModal.done ? "Mot de passe mis à jour" : "Réinitialiser le mot de passe"}
            </h3>
            <p style={{ margin: "0 0 14px", color: "var(--muted)", fontSize: 14 }}>
              {pwdModal.user.prenom} {pwdModal.user.nom} · {pwdModal.user.email}
            </p>

            {pwdModal.done ? (
              <>
                <p style={{ margin: "0 0 10px", fontSize: 14 }}>
                  Communiquez ce mot de passe temporaire à la personne (par téléphone ou en privé), puis demandez-lui de le
                  changer après connexion.
                </p>
                <div
                  style={{
                    display: "flex",
                    gap: 8,
                    alignItems: "center",
                    background: "var(--bg-soft)",
                    border: "1px solid var(--line)",
                    borderRadius: 12,
                    padding: "12px 14px",
                    marginBottom: 14,
                  }}
                >
                  <code style={{ flex: 1, fontSize: 16, fontWeight: 800, letterSpacing: 0.5 }}>{pwdModal.password}</code>
                  <button type="button" className="nodafa-btn nodafa-btn-ghost" style={{ padding: "8px 12px" }} onClick={copyPassword}>
                    Copier
                  </button>
                </div>
                <button type="button" className="nodafa-btn nodafa-btn-primary" style={{ width: "100%" }} onClick={() => setPwdModal(null)}>
                  Fermer
                </button>
              </>
            ) : (
              <>
                <label style={{ display: "block", fontWeight: 700, fontSize: 13, marginBottom: 6 }}>
                  Nouveau mot de passe temporaire
                </label>
                <div style={{ display: "flex", gap: 8, marginBottom: 12 }}>
                  <input
                    type="text"
                    value={pwdModal.password}
                    onChange={(e) => setPwdModal({ ...pwdModal, password: e.target.value })}
                    style={{
                      flex: 1,
                      padding: "12px 14px",
                      borderRadius: 12,
                      border: "1px solid var(--line)",
                      background: "var(--bg)",
                      color: "var(--ink)",
                      fontWeight: 700,
                    }}
                  />
                  <button
                    type="button"
                    className="nodafa-btn nodafa-btn-ghost"
                    style={{ padding: "8px 12px" }}
                    onClick={() => setPwdModal({ ...pwdModal, password: generateTempPassword() })}
                  >
                    Générer
                  </button>
                </div>

                <label
                  style={{
                    display: "flex",
                    gap: 10,
                    alignItems: "center",
                    marginBottom: 16,
                    fontSize: 14,
                    cursor: "pointer",
                  }}
                >
                  <input
                    type="checkbox"
                    checked={pwdModal.restoreAccess}
                    onChange={(e) => setPwdModal({ ...pwdModal, restoreAccess: e.target.checked })}
                  />
                  Restaurer l&apos;accès (réactiver le compte)
                </label>

                <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
                  <button
                    type="button"
                    className="nodafa-btn nodafa-btn-ghost"
                    style={{ padding: "10px 14px" }}
                    disabled={busyId === pwdModal.user.id}
                    onClick={() => setPwdModal(null)}
                  >
                    Annuler
                  </button>
                  <button
                    type="button"
                    className="nodafa-btn nodafa-btn-primary"
                    style={{ padding: "10px 14px", background: "#0f766e" }}
                    disabled={busyId === pwdModal.user.id}
                    onClick={submitPasswordReset}
                  >
                    {busyId === pwdModal.user.id ? "Enregistrement..." : "Enregistrer"}
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </AdminShell>
  );
}
