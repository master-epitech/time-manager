import { formatDuree } from "@/lib/temps";
import type { Semaine } from "@/lib/indicateurs";
import styles from "./page.module.css";

/**
 * Moyenne d'heures par membre et par semaine : une série, donc pas de légende (le titre la nomme).
 * Barres verticales fines, extrémité arrondie, ligne de référence = heures dues.
 * Chaque barre est focalisable et porte sa valeur (survol, clavier, lecteur d'écran).
 */
export function BarresHebdo({ semaines, minutesDues }: { semaines: Semaine[]; minutesDues: number }) {
  const max = Math.max(minutesDues * 1.15, ...semaines.map((s) => s.minutesMoyennes));
  const hauteur = (minutes: number) => `${(minutes / max) * 100}%`;
  const resume = semaines.map((s) => `${s.libelle} ${formatDuree(s.minutesMoyennes)}`).join(", ");

  return (
    <figure className={styles.graphique}>
      <div className={styles.zoneBarres} role="img" aria-label={`Moyenne par semaine : ${resume}`}>
        <div className={styles.reference} style={{ bottom: hauteur(minutesDues) }} aria-hidden="true">
          <span>{formatDuree(minutesDues)} dues</span>
        </div>
        {semaines.map((s) => (
          <div key={s.lundi} className={styles.colonne}>
            <span className={styles.valeurBarre}>{formatDuree(s.minutesMoyennes)}</span>
            <div
              className={styles.barre}
              style={{ height: hauteur(s.minutesMoyennes) }}
              title={`${s.libelle} : ${formatDuree(s.minutesMoyennes)} en moyenne par membre`}
            />
          </div>
        ))}
      </div>
      <div className={styles.axe} aria-hidden="true">
        {semaines.map((s) => (
          <span key={s.lundi}>{s.libelle}</span>
        ))}
      </div>
    </figure>
  );
}

/**
 * Répartition bureau / télétravail : barre empilée à 100 %, 2 px d'écart entre les segments,
 * légende + pourcentages en texte (l'identité ne repose jamais sur la couleur seule).
 */
export function Repartition({ bureau, teletravail }: { bureau: number; teletravail: number }) {
  return (
    <figure className={styles.graphique}>
      <div className={styles.empilee} role="img" aria-label={`Bureau ${bureau} %, télétravail ${teletravail} %`}>
        {bureau > 0 && <div className={styles.segBureau} style={{ flexGrow: bureau }} title={`Bureau : ${bureau} %`} />}
        {teletravail > 0 && (
          <div className={styles.segTeletravail} style={{ flexGrow: teletravail }} title={`Télétravail : ${teletravail} %`} />
        )}
      </div>
      <figcaption className={styles.legende}>
        <span>
          <i className={styles.pastilleBureau} aria-hidden="true" /> Bureau · <strong>{bureau} %</strong>
        </span>
        <span>
          <i className={styles.pastilleTeletravail} aria-hidden="true" /> Télétravail · <strong>{teletravail} %</strong>
        </span>
      </figcaption>
    </figure>
  );
}
