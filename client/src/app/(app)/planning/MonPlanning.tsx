"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { PageHeader } from "@/components/layout";
import { Button, Card, Icon } from "@/components/ui";
import {
  api,
  ApiError,
  type Absence,
  type PlanningDay,
  type TeleworkPlan,
} from "@/lib/api";
import { useSession } from "@/lib/auth/SessionProvider";
import { cn } from "@/lib/cn";
import { useMaintenant } from "@/lib/hooks/useMaintenant";
import {
  bornesGrille,
  construireGrille,
  debutMois,
  decalerMois,
  libelleMois,
  resumerMois,
  type CaseJour,
} from "@/lib/planning";
import {
  formatDuree,
  formatHeure,
  formatJourCourt,
  jourIso,
} from "@/lib/temps";
import styles from "./page.module.css";

const JOURS_SEMAINE = ["Lun.", "Mar.", "Mer.", "Jeu.", "Ven.", "Sam.", "Dim."];

type Donnees = {
  jours: PlanningDay[];
  demandes: Absence[];
  teletravail: TeleworkPlan[];
};

export function MonPlanning() {
  const { session } = useSession();
  const maintenant = useMaintenant();
  const fuseau =
    session.statut === "connecte"
      ? session.me.organisation.timezone
      : "Europe/Paris";
  const aujourdhui = jourIso(maintenant, fuseau);
  const moisCourant = debutMois(aujourdhui);

  const [decalage, setDecalage] = useState(0);
  const premier = decalerMois(moisCourant, decalage);

  // Données rangées par mois : changer de mois n'efface pas l'écran pendant le chargement
  const [donnees, setDonnees] = useState<Record<string, Donnees>>({});
  const [erreur, setErreur] = useState<string | null>(null);

  useEffect(() => {
    let actif = true;
    const { debut, fin } = bornesGrille(premier);
    Promise.all([
      api.planning.mine({ from: debut, to: fin }),
      // Les congés en attente sont un plus : leur échec n'empêche pas d'afficher le planning
      api.absences.mine().catch(() => ({ data: [] as Absence[] })),
      api.telework.mine().catch(() => ({ data: [] as TeleworkPlan[] })),
    ])
      .then(([planning, demandes, teletravail]) => {
        if (!actif) return;
        setDonnees((d) => ({
          ...d,
          [premier]: {
            jours: planning.data,
            demandes: demandes.data,
            teletravail: teletravail.data,
          },
        }));
        setErreur(null);
      })
      .catch(
        (e) =>
          actif &&
          setErreur(
            e instanceof ApiError
              ? e.message
              : "Impossible de charger votre planning.",
          ),
      );
    return () => {
      actif = false;
    };
  }, [premier]);

  const mois = donnees[premier];
  const semaines = useMemo(
    () =>
      mois
        ? construireGrille(
            premier,
            mois.jours,
            mois.demandes,
            aujourdhui,
            mois.teletravail,
          )
        : [],
    [mois, premier, aujourdhui],
  );
  const resume = resumerMois(semaines);
  const titreMois = libelleMois(premier);
  const moisEnCours = decalage === 0;

  return (
    <>
      <PageHeader
        titre="Mon planning"
        sousTitre="Bureau, télétravail, congés et jours fériés"
        actions={
          <>
            <Button
              variant="secondaire"
              onClick={() => setDecalage((d) => d - 1)}
              aria-label="Mois précédent"
            >
              ←
            </Button>
            <span className={styles.mois} aria-live="polite">
              {titreMois}
            </span>
            <Button
              variant="secondaire"
              onClick={() => setDecalage((d) => d + 1)}
              aria-label="Mois suivant"
            >
              →
            </Button>
            {!moisEnCours && (
              <Button variant="secondaire" onClick={() => setDecalage(0)}>
                Ce mois-ci
              </Button>
            )}
          </>
        }
      />

      {erreur && !mois ? (
        <Card>
          <p role="alert">{erreur}</p>
        </Card>
      ) : !mois ? (
        <p role="status" className={styles.discret}>
          Chargement…
        </p>
      ) : (
        <div className={styles.disposition}>
          <div className={styles.cadreCalendrier}>
            <table className={styles.calendrier}>
              <caption className="sr-only">Planning de {titreMois}</caption>
              <thead>
                <tr>
                  {JOURS_SEMAINE.map((j) => (
                    <th key={j} scope="col">
                      {j}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {semaines.map((semaine) => (
                  <tr key={semaine[0].jour}>
                    {semaine.map((c) => (
                      <Jour key={c.jour} c={c} fuseau={fuseau} />
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <aside className={styles.colonne}>
            <Card titre="Faire une demande">
              <div className={styles.demandes}>
                <Link
                  href="/demandes?nouvelle=teletravail"
                  className={cn(styles.demande, styles.demandeTeletravail)}
                >
                  <Icon name="house" size={18} /> Télétravail exceptionnel
                </Link>
                <Link
                  href="/demandes?nouvelle=1"
                  className={cn(styles.demande, styles.demandeConge)}
                >
                  <Icon name="sun" size={18} /> Demander un congé
                </Link>
              </div>
            </Card>

            <Card titre={`${titreMois} en bref`}>
              <dl className={styles.resume}>
                <div>
                  <dt>
                    {moisEnCours
                      ? `Heures réalisées (au ${aujourdhui.slice(8, 10)}/${aujourdhui.slice(5, 7)})`
                      : "Heures réalisées"}
                  </dt>
                  <dd>{formatDuree(resume.minutes)}</dd>
                </div>
                <div>
                  <dt>Jours de télétravail</dt>
                  <dd>{resume.joursTeletravail} j</dd>
                </div>
                <div
                  className={
                    resume.aRegulariser > 0 ? styles.alerte : undefined
                  }
                >
                  <dt>
                    {resume.aRegulariser > 0 && (
                      <Icon name="warning" size={14} />
                    )}{" "}
                    À régulariser
                  </dt>
                  <dd>{resume.aRegulariser}</dd>
                </div>
              </dl>
              <p className={styles.note}>
                Le lieu du pointage (bureau ou télétravail) est déduit de ce
                planning validé : rien à choisir au moment de pointer.
              </p>
            </Card>

            <Card titre="Légende">
              <ul className={styles.legende}>
                <li>
                  <span className={styles.temoinBureau} aria-hidden="true" />{" "}
                  Jour sans marque = bureau
                </li>
                <li className={styles.texteTeletravail}>
                  <Icon name="house" size={16} /> Télétravail (pointillés = en attente)
                </li>
                <li className={styles.texteConge}>
                  <Icon name="sun" size={16} /> Congé (pointillés = en attente)
                </li>
                <li>
                  <span className={styles.mono}>08:30–12:00</span> Sessions
                  pointées, total du jour en lilas
                </li>
                <li>
                  <span className={styles.temoinFerie} aria-hidden="true" />{" "}
                  Jour férié
                </li>
              </ul>
            </Card>
          </aside>
        </div>
      )}
    </>
  );
}

/** Une case du calendrier : marques du jour, sessions pointées, total */
function Jour({ c, fuseau }: { c: CaseJour; fuseau: string }) {
  const sessionsVisibles = c.sessions.slice(0, 3);
  return (
    <td
      className={cn(
        styles.case,
        !c.dansLeMois && styles.horsMois,
        (c.weekend || c.ferie) && styles.nonTravaille,
        c.aRegulariser && styles.caseAlerte,
        c.aujourdhui && styles.caseAujourdhui,
      )}
      aria-current={c.aujourdhui ? "date" : undefined}
    >
      <span className="sr-only">{formatJourCourt(c.jour)}</span>
      <div className={styles.enteteCase} aria-hidden="true">
        <span className={styles.numero}>{Number(c.jour.slice(8, 10))}</span>
        {c.aujourdhui && <span className={styles.auj}>Aujourd&apos;hui</span>}
      </div>

      <div className={styles.marques}>
        {c.ferie && <span className={styles.ferie}>Férié · {c.ferie}</span>}
        {c.absence && (
          <span className={cn(styles.marque, styles.marqueConge)}>
            <Icon name="sun" size={12} /> {c.absence}
          </span>
        )}
        {c.congeEnAttente && (
          <span className={cn(styles.marque, styles.marqueAttente)}>
            <Icon name="sun" size={12} /> {c.congeEnAttente}
            <span className="sr-only"> (en attente de validation)</span>
          </span>
        )}
        {c.teletravail && (
          <span className={cn(styles.marque, styles.marqueTeletravail)}>
            <Icon name="house" size={12} />{" "}
            {c.aVenir ? "Télétravail prévu" : "Télétravail"}
          </span>
        )}
        {c.teletravailEnAttente && (
          <span className={cn(styles.marque, styles.marqueTeletravailAttente)}>
            <Icon name="house" size={12} /> Télétravail
            <span className="sr-only"> (en attente de validation)</span>
          </span>
        )}
      </div>

      {sessionsVisibles.length > 0 && (
        <ul className={styles.sessions}>
          {sessionsVisibles.map((s) => (
            <li key={s.entryAt}>
              {formatHeure(s.entryAt, fuseau)}–
              {s.exitAt ? (
                formatHeure(s.exitAt, fuseau)
              ) : c.aujourdhui && s.status === "OPEN" ? (
                <strong>en cours</strong>
              ) : (
                <strong>?</strong>
              )}
            </li>
          ))}
          {c.sessions.length > sessionsVisibles.length && (
            <li>+{c.sessions.length - sessionsVisibles.length}</li>
          )}
        </ul>
      )}

      {c.aRegulariser ? (
        <span className={styles.aRegulariser}>
          <Icon name="warning" size={12} /> À régulariser
        </span>
      ) : (
        c.minutes > 0 && (
          <span className={styles.total}>= {formatDuree(c.minutes)}</span>
        )
      )}
    </td>
  );
}
