"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { PageHeader } from "@/components/layout";
import { Card, Icon, Input, Select } from "@/components/ui";
import { api, ApiError, type Kpis, type Team } from "@/lib/api";
import { toutesLesPages } from "@/lib/api/pagination";
import { useSession } from "@/lib/auth/SessionProvider";
import { periodePour, periodePrecedente, statistiques, type ChoixPeriode, type Periode } from "@/lib/indicateurs";
import { MINUTES_DUES_SEMAINE, sessionsDepuisEvenements } from "@/lib/pointage";
import { formatDuree, jourIso } from "@/lib/temps";
import { BarresHebdo, Repartition } from "./Graphiques";
import styles from "./page.module.css";

type Donnees = { kpis: Kpis; precedents: Kpis | null; stats: ReturnType<typeof statistiques> };

const OPTIONS_PERIODE: { value: ChoixPeriode; label: string }[] = [
  { value: "semaine", label: "Cette semaine" },
  { value: "mois", label: "Ce mois" },
  { value: "4-semaines", label: "4 dernières semaines" },
  { value: "personnalisee", label: "Personnalisée…" },
];

const dateFr = (jour: string) => `${jour.slice(8, 10)}/${jour.slice(5, 7)}/${jour.slice(0, 4)}`;

export function Indicateurs() {
  const { session } = useSession();
  const me = session.statut === "connecte" ? session.me : null;
  const fuseau = me?.organisation.timezone ?? "Europe/Paris";
  const aujourdhui = jourIso(new Date(), fuseau);

  // Filtres (TM-81)
  const [equipes, setEquipes] = useState<Team[] | null>(null);
  const [equipeId, setEquipeId] = useState("");
  const [choix, setChoix] = useState<ChoixPeriode>("4-semaines");
  const [perso, setPerso] = useState<Periode>(() => periodePour("mois", aujourdhui));
  const periode = choix === "personnalisee" ? perso : periodePour(choix, aujourdhui);
  const periodeValide = periode.from <= periode.to;

  const [donnees, setDonnees] = useState<Donnees | null>(null);
  const [erreur, setErreur] = useState<string | null>(null);

  useEffect(() => {
    if (!me) return;
    let actif = true;
    api.teams
      .list()
      .then(({ data }) => {
        if (!actif) return;
        const visibles = data.filter((e) => e.isActive && (me.activeProfile.code !== "MANAGER" || e.manager?.id === me.user.id));
        setEquipes(visibles);
        setEquipeId((id) => id || visibles[0]?.id || "");
      })
      .catch((e) => actif && setErreur(e instanceof ApiError ? e.message : "Impossible de charger les équipes."));
    return () => {
      actif = false;
    };
  }, [me]);

  useEffect(() => {
    if (!equipeId || !periodeValide) return;
    let actif = true;
    Promise.all([
      api.dashboard.team(equipeId, periode),
      // La comparaison est un bonus : son échec n'empêche pas l'affichage
      api.dashboard.team(equipeId, periodePrecedente(periode)).catch(() => null),
      toutesLesPages((page) => api.perimetre.clockEvents({ teamId: equipeId, ...periode, page, pageSize: 100 })),
    ])
      .then(([kpis, precedents, evenements]) => {
        if (!actif) return;
        const maintenant = new Date();
        const sessions = sessionsDepuisEvenements(evenements, maintenant, fuseau);
        setDonnees({ kpis, precedents, stats: statistiques(sessions, kpis.headcount, periode, maintenant) });
        setErreur(null);
      })
      .catch((e) => actif && setErreur(e instanceof ApiError ? e.message : "Impossible de charger les indicateurs."));
    return () => {
      actif = false;
    };
    // periode est recalculée à chaque rendu : on dépend de ses bornes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [equipeId, periode.from, periode.to, periodeValide, fuseau]);

  if (!me) return null;
  const equipe = equipes?.find((e) => e.id === equipeId);
  const kpis = donnees?.kpis;
  const prec = donnees?.precedents;
  const anonyme = !!kpis && (kpis.anonymized || kpis.headcount < 3);

  /** Écart avec la période précédente, en texte (jamais la couleur seule) */
  const ecart = (actuel: number | null | undefined, avant: number | null | undefined, unite: string, format = (n: number) => `${n}`) => {
    if (actuel == null || avant == null) return "pas de comparaison";
    const diff = Math.round((actuel - avant) * 10) / 10;
    if (diff === 0) return "stable vs période précédente";
    return `${diff > 0 ? "+" : "−"} ${format(Math.abs(diff))}${unite} vs période précédente`;
  };

  return (
    <>
      <PageHeader
        titre="Indicateurs"
        sousTitre={`Calculés par le serveur · du ${dateFr(periode.from)} au ${dateFr(periode.to)}`}
      />

      <section className={styles.filtres} aria-label="Filtres">
        <Select
          label="Équipe"
          value={equipeId}
          onChange={(e) => {
            setEquipeId(e.target.value);
            setDonnees(null);
          }}
          options={(equipes ?? []).map((e) => ({ value: e.id, label: e.name }))}
          disabled={!equipes || equipes.length < 2}
        />
        <Select label="Période" value={choix} onChange={(e) => setChoix(e.target.value as ChoixPeriode)} options={OPTIONS_PERIODE} />
        {choix === "personnalisee" && (
          <>
            <Input
              label="Du"
              type="date"
              value={perso.from}
              max={aujourdhui}
              onChange={(e) => setPerso((p) => ({ ...p, from: e.target.value }))}
            />
            <Input
              label="Au"
              type="date"
              value={perso.to}
              max={aujourdhui}
              onChange={(e) => setPerso((p) => ({ ...p, to: e.target.value }))}
              erreur={periodeValide ? undefined : "La date de fin doit suivre la date de début."}
            />
          </>
        )}
      </section>

      {erreur ? (
        <Card>
          <p role="alert">{erreur}</p>
        </Card>
      ) : equipes && equipes.length === 0 ? (
        <Card>
          <p>Aucune équipe à afficher pour votre profil.</p>
        </Card>
      ) : !kpis || !donnees ? (
        <p role="status" className={styles.discret}>
          Chargement…
        </p>
      ) : (
        <>
          <section className={styles.cartes} aria-label="Indicateurs clés">
            <article className={styles.carte}>
              <span className={styles.libelle}>Moyenne par jour de présence</span>
              <span className={styles.valeur}>{anonyme || donnees.stats.moyenneJour == null ? "—" : formatDuree(donnees.stats.moyenneJour)}</span>
              <span className={styles.discret}>{anonyme ? "masquée (moins de 3 membres)" : "par personne, hors sessions incomplètes"}</span>
            </article>
            <article className={styles.carte}>
              <span className={styles.libelle}>Taux de présence</span>
              <span className={styles.valeur}>{anonyme || kpis.presenceRate == null ? "—" : `${kpis.presenceRate} %`}</span>
              <span className={styles.discret}>
                {anonyme ? "masqué (moins de 3 membres)" : ecart(kpis.presenceRate, prec?.presenceRate, " points")}
              </span>
            </article>
            <article className={styles.carte}>
              <span className={styles.libelle}>Retards</span>
              <span className={styles.valeur}>{kpis.lateCount}</span>
              <span className={styles.discret}>{ecart(kpis.lateCount, prec?.lateCount, "")}</span>
            </article>
            <article className={styles.carte}>
              <span className={styles.libelle}>Heures supplémentaires</span>
              <span className={styles.valeur}>{formatDuree(kpis.overtimeMinutes)}</span>
              <span className={styles.discret}>équipe, au-delà de 35 h par semaine</span>
            </article>
            <article className={`${styles.carte} ${kpis.anomalyCount > 0 ? styles.alerte : ""}`}>
              <span className={styles.libelle}>
                <Icon name="warning" size={16} /> Anomalies ouvertes
              </span>
              <span className={styles.valeur}>{kpis.anomalyCount}</span>
              <Link href="/equipe/anomalies" className={styles.lien}>
                Voir les anomalies →
              </Link>
            </article>
          </section>

          {anonyme ? (
            <Card titre={`Équipe « ${equipe?.name ?? ""} » (${kpis.headcount} membre${kpis.headcount > 1 ? "s" : ""})`}>
              <p className={styles.insuffisant}>Données insuffisantes</p>
              <p className={styles.discret}>
                Aucune moyenne de groupe sous 3 membres (RGPD) : on ne pourrait pas cacher les heures d&apos;une personne.
              </p>
            </Card>
          ) : (
            <div className={styles.graphiques}>
              <section className={styles.panneau} aria-labelledby="titre-hebdo">
                <div className={styles.panneauEntete}>
                  <h2 id="titre-hebdo" className={styles.panneauTitre}>
                    Moyenne d&apos;heures par membre et par semaine
                  </h2>
                  <span className={styles.discret}>Trait pointillé = heures dues ({formatDuree(MINUTES_DUES_SEMAINE)})</span>
                </div>
                <BarresHebdo semaines={donnees.stats.parSemaine} minutesDues={MINUTES_DUES_SEMAINE} />
              </section>
              <section className={styles.panneau} aria-labelledby="titre-repartition">
                <h2 id="titre-repartition" className={styles.panneauTitre}>
                  Répartition de la présence
                </h2>
                {donnees.stats.repartition ? (
                  <Repartition {...donnees.stats.repartition} />
                ) : (
                  <p className={styles.discret}>Aucune heure travaillée sur la période.</p>
                )}
              </section>
            </div>
          )}

          <p className={styles.discret}>
            Indicateurs de pilotage, aucune sanction automatique. Retard : arrivée après 09:15. La semaine en cours est
            partielle.
          </p>
        </>
      )}
    </>
  );
}
