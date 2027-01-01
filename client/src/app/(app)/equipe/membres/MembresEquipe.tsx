"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { PageHeader } from "@/components/layout";
import { Badge, Card, Icon, Input, Select, type IconName } from "@/components/ui";
import { api, ApiError, type Absence, type Anomaly, type Team, type User, type WorkSession } from "@/lib/api";
import { toutesLesPages } from "@/lib/api/pagination";
import { useSession } from "@/lib/auth/SessionProvider";
import { LIBELLE_CONTRAT } from "@/lib/comptes";
import { LIBELLE_STATUT, statutMaintenant, type CodeStatut } from "@/lib/equipe";
import { useMaintenant } from "@/lib/hooks/useMaintenant";
import { MINUTES_DUES_SEMAINE, sessionsDepuisEvenements, totalMinutes } from "@/lib/pointage";
import { ajouterJours, formatDuree, formatHeure, jourIso, lundiDe } from "@/lib/temps";
import { cn } from "@/lib/cn";
import styles from "./page.module.css";

type Donnees = { membres: User[]; sessions: WorkSession[]; absences: Absence[]; anomalies: Anomaly[] };

/** Les quatre compteurs du haut de l'écran : couleur ET icône du domaine, jamais la couleur seule */
const COMPTEURS: { code: CodeStatut; icone: IconName; libelle: (n: number) => string }[] = [
  { code: "present", icone: "clock", libelle: (n) => (n > 1 ? "présents" : "présent") },
  { code: "teletravail", icone: "house", libelle: () => "en télétravail" },
  { code: "conge", icone: "sun", libelle: () => "en congé" },
  { code: "absent", icone: "warning", libelle: (n) => (n > 1 ? "absents" : "absent") },
];

/** Badge de la colonne « Maintenant » selon le statut */
const DOMAINE_STATUT = {
  present: "temps",
  teletravail: "teletravail",
  conge: "conges",
  absent: "anomalie",
} as const;

export function MembresEquipe() {
  const { session } = useSession();
  const me = session.statut === "connecte" ? session.me : null;
  const maintenant = useMaintenant(60_000);
  const fuseau = me?.organisation.timezone ?? "Europe/Paris";
  const aujourdhui = jourIso(maintenant, fuseau);
  const lundi = lundiDe(aujourdhui);

  const [equipes, setEquipes] = useState<Team[] | null>(null);
  const [equipeId, setEquipeId] = useState<string>("");
  const [donnees, setDonnees] = useState<Donnees | null>(null);
  const [majA, setMajA] = useState<Date | null>(null);
  const [erreur, setErreur] = useState<string | null>(null);
  const [recherche, setRecherche] = useState("");
  const [filtreStatut, setFiltreStatut] = useState<CodeStatut | "">("");

  // Équipes visibles : celles que je dirige (manager), toutes pour la direction
  useEffect(() => {
    if (!me) return;
    let actif = true;
    api.teams
      .list()
      .then(({ data }) => {
        if (!actif) return;
        const miennes = data.filter((e) => e.isActive && (me.activeProfile.code !== "MANAGER" || e.manager?.id === me.user.id));
        setEquipes(miennes);
        setEquipeId((id) => id || miennes[0]?.id || "");
      })
      .catch((e) => actif && setErreur(e instanceof ApiError ? e.message : "Impossible de charger vos équipes."));
    return () => {
      actif = false;
    };
  }, [me]);

  // Données de l'équipe choisie pour la semaine en cours
  useEffect(() => {
    if (!equipeId) return;
    let actif = true;
    const semaine = { teamId: equipeId, from: lundi, to: ajouterJours(lundi, 6) };
    Promise.all([
      api.users.list({ teamId: equipeId, status: "ACTIF", pageSize: 100 }),
      toutesLesPages((page) => api.perimetre.clockEvents({ ...semaine, page, pageSize: 100 })),
      toutesLesPages((page) => api.perimetre.absences({ teamId: equipeId, from: lundi, to: semaine.to, status: "APPROUVEE", page, pageSize: 100 })),
      toutesLesPages((page) => api.perimetre.anomalies({ teamId: equipeId, page, pageSize: 100 })),
    ])
      .then(([membres, evenements, absences, anomalies]) => {
        if (!actif) return;
        setDonnees({
          membres: membres.data.filter((m) => m.isActive),
          sessions: sessionsDepuisEvenements(evenements, new Date(), fuseau),
          absences,
          anomalies: anomalies.filter((a) => a.status !== "RESOLUE"),
        });
        setMajA(new Date());
        setErreur(null);
      })
      .catch((e) => actif && setErreur(e instanceof ApiError ? e.message : "Impossible de charger les données de l'équipe."));
    return () => {
      actif = false;
    };
  }, [equipeId, lundi, fuseau]);

  if (!me) return null;
  const equipe = equipes?.find((e) => e.id === equipeId);

  // Une ligne par membre : statut maintenant, heures de la semaine, anomalies ouvertes
  const lignes = (donnees?.membres ?? [])
    .map((m) => {
      const sessions = donnees!.sessions.filter((s) => s.userId === m.id);
      return {
        membre: m,
        statut: statutMaintenant(
          sessions.filter((s) => s.workDate === aujourdhui),
          donnees!.absences.filter((a) => a.userId === m.id),
          aujourdhui,
          fuseau,
        ),
        minutes: totalMinutes(sessions, maintenant),
        anomalies: donnees!.anomalies.filter((a) => a.userId === m.id).length,
      };
    })
    .sort((a, b) => a.membre.lastName.localeCompare(b.membre.lastName, "fr"));

  const compte = (code: CodeStatut) => lignes.filter((l) => l.statut.code === code).length;
  const filtre = recherche.trim().toLowerCase();
  const visibles = lignes.filter(
    (l) =>
      (!filtreStatut || l.statut.code === filtreStatut) &&
      (!filtre || `${l.membre.firstName} ${l.membre.lastName} ${l.membre.matricule}`.toLowerCase().includes(filtre)),
  );

  return (
    <>
      <PageHeader
        titre={equipe ? `Mon équipe · ${equipe.name}` : "Mon équipe"}
        sousTitre={
          donnees && majA ? `${lignes.length} membre${lignes.length > 1 ? "s" : ""} · mis à jour à ${formatHeure(majA, fuseau)}` : undefined
        }
        actions={
          equipes && equipes.length > 1 ? (
            <Select
              label="Équipe"
              value={equipeId}
              onChange={(e) => {
                setEquipeId(e.target.value);
                setDonnees(null);
              }}
              options={equipes.map((e) => ({ value: e.id, label: e.name }))}
            />
          ) : undefined
        }
      />

      {erreur ? (
        <Card>
          <p role="alert">{erreur}</p>
        </Card>
      ) : equipes && equipes.length === 0 ? (
        <Card>
          <p>Vous ne dirigez aucune équipe pour le moment.</p>
        </Card>
      ) : !donnees ? (
        <p role="status" className={styles.discret}>
          Chargement…
        </p>
      ) : (
        <>
          <section className={styles.compteurs} aria-label="Présence aujourd'hui">
            {COMPTEURS.map(({ code, icone, libelle }) => {
              const n = compte(code);
              return (
                <button
                  key={code}
                  type="button"
                  className={cn(styles.compteur, styles[code], filtreStatut === code && styles.compteurActif)}
                  aria-pressed={filtreStatut === code}
                  onClick={() => setFiltreStatut((f) => (f === code ? "" : code))}
                >
                  <Icon name={icone} />
                  <strong className={styles.mono}>{n}</strong> {libelle(n)}
                </button>
              );
            })}
          </section>

          <div className={styles.filtres}>
            <Input
              label="Rechercher un membre"
              type="search"
              placeholder="Nom ou matricule"
              value={recherche}
              onChange={(e) => setRecherche(e.target.value)}
            />
            <Select
              label="Statut"
              value={filtreStatut}
              onChange={(e) => setFiltreStatut(e.target.value as CodeStatut | "")}
              options={[
                { value: "", label: "Tous" },
                ...(Object.keys(LIBELLE_STATUT) as CodeStatut[]).map((c) => ({ value: c, label: LIBELLE_STATUT[c] })),
              ]}
            />
          </div>

          {visibles.length === 0 ? (
            <Card>
              <p>Aucun membre ne correspond à ces critères.</p>
            </Card>
          ) : (
            <div className={styles.cadreTableau}>
              <table className={styles.tableau}>
                <caption className="sr-only">Membres de l&apos;équipe, statut et heures de la semaine</caption>
                <thead>
                  <tr>
                    <th scope="col">Membre</th>
                    <th scope="col">Maintenant</th>
                    <th scope="col">Semaine</th>
                    <th scope="col">Anomalies</th>
                  </tr>
                </thead>
                <tbody>
                  {visibles.map(({ membre, statut, minutes, anomalies }) => {
                    const domaine = statut.code in DOMAINE_STATUT ? DOMAINE_STATUT[statut.code as keyof typeof DOMAINE_STATUT] : null;
                    return (
                      <tr key={membre.id}>
                        <th scope="row">
                          {/* Lien vers la fiche de l'employé (TM-79) */}
                          <Link href={`/equipe/membres/${membre.id}?equipe=${equipeId}`} className={styles.lienFiche}>
                            {membre.firstName} {membre.lastName}
                          </Link>
                          <span className={styles.secondaire}>
                            <span className={styles.mono}>{membre.matricule}</span> · {LIBELLE_CONTRAT[membre.contractType]}
                          </span>
                        </th>
                        <td>
                          <span className={styles.statut}>
                            {domaine ? (
                              <Badge domaine={domaine}>{statut.libelle}</Badge>
                            ) : (
                              <span className={styles.statutNeutre}>{statut.libelle}</span>
                            )}
                            <span className={styles.secondaire}>{statut.detail}</span>
                          </span>
                        </td>
                        <td className={styles.mono}>
                          {formatDuree(minutes)} <span className={styles.secondaire}>/ {formatDuree(MINUTES_DUES_SEMAINE)}</span>
                        </td>
                        <td>
                          {anomalies > 0 ? (
                            <span className={styles.anomalies}>
                              <Icon name="warning" size={14} />
                              {anomalies}
                              <span className="sr-only"> anomalie{anomalies > 1 ? "s" : ""} ouverte{anomalies > 1 ? "s" : ""}</span>
                            </span>
                          ) : (
                            <span className={styles.secondaire}>—</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          <p className={styles.discret}>
            Statut calculé à partir des pointages du jour et des congés validés. Heures de la semaine du lundi au dimanche ;
            une session incomplète est exclue jusqu&apos;à sa régularisation.
          </p>
        </>
      )}
    </>
  );
}
