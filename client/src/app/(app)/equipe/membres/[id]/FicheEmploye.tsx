"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { Card, Icon, Select } from "@/components/ui";
import { api, ApiError, type Absence, type Anomaly, type CorrectionRequest, type TeamPlanningRow } from "@/lib/api";
import { toutesLesPages } from "@/lib/api/pagination";
import { libelleType, niveauDe } from "@/lib/anomalies";
import { useSession } from "@/lib/auth/SessionProvider";
import { cn } from "@/lib/cn";
import { detailAbsence, detailCorrection } from "@/lib/demandes";
import {
  calculerIndicateurs,
  debutPeriodeFiche,
  elementsEnCours,
  joursPointes,
  LIBELLE_PERIODE,
  minutesDuJour,
  type EnCours,
  type PeriodeFiche,
} from "@/lib/fiche";
import { MINUTES_DUES_SEMAINE } from "@/lib/pointage";
import { formatDuree, formatHeure, formatJourTableau, jourIso, lundiDe } from "@/lib/temps";
import { nomComplet } from "@/lib/validations";
import styles from "./page.module.css";

type Donnees = {
  ligne: TeamPlanningRow | null;
  absences: Absence[];
  anomalies: Anomaly[];
  corrections: CorrectionRequest[];
};

/** Durée lisible pour les indicateurs : 434 → « 7 h 14 » */
function heures(minutes: number): string {
  const [h, m] = formatDuree(minutes).split(":");
  return `${Number(h)} h ${m}`;
}

export function FicheEmploye({ userId, equipeId: equipeDemandee }: { userId: string; equipeId: string | null }) {
  const { session } = useSession();
  const me = session.statut === "connecte" ? session.me : null;
  const fuseau = me?.organisation.timezone ?? "Europe/Paris";
  const aujourdhui = jourIso(new Date(), fuseau);

  const [periode, setPeriode] = useState<PeriodeFiche>("MOIS");
  const [equipeId, setEquipeId] = useState<string | null>(equipeDemandee);
  const [equipeNom, setEquipeNom] = useState<string | null>(null);
  const [donnees, setDonnees] = useState<Donnees | null>(null);
  const [erreur, setErreur] = useState<string | null>(null);

  const debut = debutPeriodeFiche(periode, aujourdhui);

  // Équipe de l'employé : celle de l'adresse, sinon la première équipe que je dirige
  useEffect(() => {
    if (!me) return;
    let actif = true;
    api.teams
      .list()
      .then(({ data }) => {
        if (!actif) return;
        const miennes = data.filter(
          (e) => e.isActive && (me.activeProfile.code !== "MANAGER" || e.manager?.id === me.user.id),
        );
        const equipe = miennes.find((e) => e.id === equipeDemandee) ?? miennes[0];
        setEquipeId(equipe?.id ?? null);
        setEquipeNom(equipe?.name ?? null);
        if (!equipe) setErreur("Aucune équipe dans votre périmètre.");
      })
      .catch((e) => actif && setErreur(e instanceof ApiError ? e.message : "Impossible de charger vos équipes."));
    return () => {
      actif = false;
    };
  }, [me, equipeDemandee]);

  useEffect(() => {
    if (!equipeId) return;
    let actif = true;
    const perimetre = { teamId: equipeId };
    Promise.all([
      api.teams.planning(equipeId, { from: lundiDe(debut), to: aujourdhui }),
      toutesLesPages((page) => api.perimetre.absences({ ...perimetre, page, pageSize: 100 })),
      toutesLesPages((page) => api.perimetre.anomalies({ ...perimetre, page, pageSize: 100 })),
      // Les corrections demandent un droit à part : sans lui, la fiche s'affiche quand même
      toutesLesPages((page) =>
        api.perimetre.corrections({ ...perimetre, status: "EN_ATTENTE", page, pageSize: 100 }),
      ).catch(() => [] as CorrectionRequest[]),
    ])
      .then(([planning, absences, anomalies, corrections]) => {
        if (!actif) return;
        const duMembre = <T extends { userId: string }>(liste: T[]) => liste.filter((x) => x.userId === userId);
        setDonnees({
          ligne: planning.data.find((l) => l.user.id === userId) ?? null,
          absences: duMembre(absences),
          anomalies: duMembre(anomalies),
          corrections: duMembre(corrections),
        });
        setErreur(null);
      })
      .catch((e) => actif && setErreur(e instanceof ApiError ? e.message : "Impossible de charger la fiche."));
    return () => {
      actif = false;
    };
  }, [equipeId, userId, debut, aujourdhui]);

  const indicateurs = useMemo(
    () =>
      donnees?.ligne
        ? calculerIndicateurs(donnees.ligne.days, donnees.absences, donnees.anomalies, debut, aujourdhui)
        : null,
    [donnees, debut, aujourdhui],
  );
  const enCours = donnees ? elementsEnCours(donnees.anomalies, donnees.absences, donnees.corrections) : [];
  const pointes = donnees?.ligne ? joursPointes(donnees.ligne.days, debut, aujourdhui) : [];
  const membre = donnees?.ligne?.user;
  const maxMinutes = Math.max(MINUTES_DUES_SEMAINE * 1.15, ...(indicateurs?.semaines.map((s) => s.minutes) ?? [0]));

  return (
    <>
      <header className={styles.entete}>
        <div>
          <Link href="/equipe/membres" className={styles.retour}>
            ← Mon équipe
          </Link>
          <h1 className={styles.titre}>{membre ? nomComplet(membre) : "Fiche employé"}</h1>
          {membre && (
            <p className={styles.sousTitre}>
              {[membre.matricule, equipeNom, membre.email].filter(Boolean).join(" · ")}
            </p>
          )}
        </div>
        <Select
          label="Période"
          value={periode}
          onChange={(e) => setPeriode(e.target.value as PeriodeFiche)}
          options={(Object.keys(LIBELLE_PERIODE) as PeriodeFiche[]).map((p) => ({
            value: p,
            label: LIBELLE_PERIODE[p],
          }))}
        />
      </header>

      {erreur && (
        <Card>
          <p role="alert">{erreur}</p>
        </Card>
      )}
      {!erreur && !donnees && (
        <p role="status" className={styles.discret}>
          Chargement de la fiche…
        </p>
      )}
      {donnees && !donnees.ligne && (
        <Card>
          <p>Cette personne ne fait pas partie de l&apos;équipe sélectionnée.</p>
          <p>
            <Link href="/equipe/membres">Retour à mon équipe</Link>
          </p>
        </Card>
      )}

      {indicateurs && (
        <>
          <section
            className={styles.indicateurs}
            aria-label={`Indicateurs · ${LIBELLE_PERIODE[periode].toLowerCase()}`}
          >
            <article className={styles.tuile}>
              <span className={styles.libelle}>Moyenne / jour</span>
              <span className={styles.valeur}>{heures(indicateurs.moyenneJour)}</span>
            </article>
            <article className={styles.tuile}>
              <span className={styles.libelle}>Moyenne / semaine</span>
              <span className={styles.valeur}>{heures(indicateurs.moyenneSemaine)}</span>
            </article>
            <article className={styles.tuile}>
              <span className={styles.libelle}>Retards</span>
              <span className={styles.valeur}>
                {indicateurs.retards} <span className={styles.precision}>· {indicateurs.tauxRetard} % des jours</span>
              </span>
            </article>
            <article className={styles.tuile}>
              <span className={styles.libelle}>Heures supplémentaires</span>
              <span className={styles.valeur}>+ {heures(indicateurs.heuresSup)}</span>
            </article>
            <article className={cn(styles.tuile, indicateurs.anomaliesOuvertes > 0 && styles.tuileAlerte)}>
              <span className={styles.libelle}>
                {indicateurs.anomaliesOuvertes > 0 && <Icon name="warning" size={14} />} Anomalies ouvertes
              </span>
              <span className={styles.valeur}>{indicateurs.anomaliesOuvertes}</span>
            </article>
          </section>

          <div className={styles.milieu}>
            <Card titre="Heures par semaine" actions={<span className={styles.discret}>Ligne grise : 35 h dues</span>}>
              <div className={styles.graphique} role="img" aria-label="Heures pointées par semaine">
                <div
                  className={styles.ligneDue}
                  style={{ bottom: `${(MINUTES_DUES_SEMAINE / maxMinutes) * 100}%` }}
                  aria-hidden="true"
                />
                {indicateurs.semaines.map((s) => (
                  <div key={s.lundi} className={styles.colonne} title={`Semaine ${s.numero} : ${heures(s.minutes)}`}>
                    {/* Valeur posée sur le haut de la colonne : la hauteur de la colonne reste exacte */}
                    <span className={styles.barre} style={{ height: `${(s.minutes / maxMinutes) * 100}%` }}>
                      <span className={styles.valeurBarre}>{Math.round(s.minutes / 60)} h</span>
                    </span>
                  </div>
                ))}
              </div>
              <div className={styles.axe} aria-hidden="true">
                {indicateurs.semaines.map((s) => (
                  <span key={s.lundi}>S{s.numero}</span>
                ))}
              </div>
              <table className="sr-only">
                <caption>Heures par semaine</caption>
                <tbody>
                  {indicateurs.semaines.map((s) => (
                    <tr key={s.lundi}>
                      <th scope="row">Semaine {s.numero}</th>
                      <td>{heures(s.minutes)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card>

            <Card titre="Présence et congés">
              {indicateurs.joursTravailles === 0 ? (
                <p className={styles.discret}>Aucun jour travaillé sur la période.</p>
              ) : (
                <>
                  <div
                    className={styles.repartition}
                    role="img"
                    aria-label={`Bureau ${100 - indicateurs.partTeletravail} %, télétravail ${indicateurs.partTeletravail} %`}
                  >
                    <span className={styles.partBureau} style={{ flexGrow: 100 - indicateurs.partTeletravail }} />
                    <span className={styles.partTeletravail} style={{ flexGrow: indicateurs.partTeletravail }} />
                  </div>
                  <div className={styles.legendeRepartition}>
                    <span>
                      <span className={cn(styles.pastille, styles.pastilleBureau)} aria-hidden="true" /> Bureau ·{" "}
                      {100 - indicateurs.partTeletravail} %
                    </span>
                    <span>
                      <span className={cn(styles.pastille, styles.pastilleTeletravail)} aria-hidden="true" />{" "}
                      Télétravail · {indicateurs.partTeletravail} %
                    </span>
                  </div>
                </>
              )}
              <dl className={styles.chiffres}>
                <div>
                  <dt>Jours travaillés</dt>
                  <dd>{indicateurs.joursTravailles} j</dd>
                </div>
                <div>
                  <dt>Heures réalisées</dt>
                  <dd>{heures(indicateurs.minutes)}</dd>
                </div>
                <div>
                  <dt>Congés pris (période)</dt>
                  <dd>{indicateurs.congesPris} j</dd>
                </div>
              </dl>
            </Card>
          </div>

          <Card titre="Anomalies et demandes en cours">
            {enCours.length === 0 ? (
              <p className={styles.discret}>
                <Icon name="check" size={16} /> Rien en attente pour cette personne.
              </p>
            ) : (
              <ul className={styles.enCours}>
                {enCours.map((e) => (
                  <ElementEnCours key={`${e.nature}-${e.id}`} element={e} fuseau={fuseau} />
                ))}
              </ul>
            )}
          </Card>

          <Card titre="Pointages détaillés">
            {pointes.length === 0 ? (
              <p className={styles.discret}>Aucun pointage sur la période.</p>
            ) : (
              <div className={styles.cadreTableau}>
                <table className={styles.tableau}>
                  <caption className="sr-only">Pointages détaillés · {LIBELLE_PERIODE[periode].toLowerCase()}</caption>
                  <thead>
                    <tr>
                      <th scope="col">Jour</th>
                      <th scope="col">Sessions</th>
                      <th scope="col">Lieu</th>
                      <th scope="col">Total</th>
                    </tr>
                  </thead>
                  <tbody>
                    {pointes.map((j) => {
                      const incomplet = j.sessions.some(
                        (s) => s.status === "INCOMPLETE" || (s.status === "OPEN" && j.date < aujourdhui),
                      );
                      return (
                        <tr key={j.date}>
                          <th scope="row">{formatJourTableau(j.date)}</th>
                          <td className={styles.mono}>
                            {j.sessions.map((s, i) => (
                              <span key={s.entryAt}>
                                {i > 0 && " · "}
                                {formatHeure(s.entryAt, fuseau)} →{" "}
                                {s.exitAt ? (
                                  formatHeure(s.exitAt, fuseau)
                                ) : s.status === "OPEN" && j.date === aujourdhui ? (
                                  "en cours"
                                ) : (
                                  <strong className={styles.incomplete}>incomplète</strong>
                                )}
                              </span>
                            ))}
                          </td>
                          <td>{j.sessions.some((s) => s.workMode === "REMOTE") ? "Télétravail" : "Bureau"}</td>
                          <td className={styles.mono}>{incomplet ? "exclue" : heures(minutesDuJour(j))}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </>
      )}
    </>
  );
}

/** Une ligne « en cours » : anomalie à traiter ou demande à valider, avec le lien vers l'écran qui la traite */
function ElementEnCours({ element, fuseau }: { element: EnCours; fuseau: string }) {
  if (element.nature === "ANOMALIE") {
    const a = element.anomalie;
    const aTraiter = niveauDe(a.type) === "A_TRAITER";
    return (
      <li className={cn(styles.element, aTraiter ? styles.elementAnomalie : styles.elementInfo)}>
        <span>
          <strong>{libelleType(a.type)}</strong> · {formatJourTableau(a.anomalyDate)}
          {a.detail && ` · ${a.detail}`}
        </span>
        <Link href="/equipe/anomalies">Traiter dans « Anomalies » →</Link>
      </li>
    );
  }
  if (element.nature === "ABSENCE") {
    const a = element.absence;
    return (
      <li className={cn(styles.element, styles.elementConge)}>
        <span>
          <strong>{a.typeLabel}</strong> · {detailAbsence(a)} · en attente
        </span>
        <Link href="/equipe/a-valider">Traiter dans « À valider » →</Link>
      </li>
    );
  }
  const c = element.correction;
  return (
    <li className={cn(styles.element, styles.elementCorrection)}>
      <span>
        <strong>Correction de pointage</strong> · {detailCorrection(c, fuseau)} · en attente
      </span>
      <Link href="/equipe/a-valider">Traiter dans « À valider » →</Link>
    </li>
  );
}
