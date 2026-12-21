"use client";

import { useState, type FormEvent } from "react";
import { Button, Card, Icon, Input, Select } from "@/components/ui";
import { api, type AbsenceType, type LeaveBalance, type TeleworkPlan } from "@/lib/api";
import { cn } from "@/lib/cn";
import { joursOuvres, messageErreurDemande, type NatureDemande } from "@/lib/demandes";
import { verifierJourTeletravail } from "@/lib/teletravail";
import styles from "./page.module.css";

type Props = {
  types: AbsenceType[];
  soldes: LeaveBalance[];
  /** Jours de télétravail déjà demandés ou validés, pour éviter les doublons */
  teletravail: TeleworkPlan[];
  natureInitiale?: NatureDemande;
  /** Jour courant dans le fuseau de l'organisation */
  aujourdhui: string;
  onEnvoye: (message: string) => void;
  onAnnuler: () => void;
};

/** Heure locale "08:50" d'un jour "2026-11-13" → instant ISO envoyé à l'API */
function instant(jour: string, heure: string): string | undefined {
  return heure ? new Date(`${jour}T${heure}:00`).toISOString() : undefined;
}

/** Nouvelle demande : absence (congé, RTT…), jour de télétravail ponctuel (TM-101) ou correction d'un pointage */
export function FormulaireDemande({
  types,
  soldes,
  teletravail,
  natureInitiale = "ABSENCE",
  aujourdhui,
  onEnvoye,
  onAnnuler,
}: Props) {
  const [nature, setNature] = useState<NatureDemande>(natureInitiale);
  const [typeId, setTypeId] = useState(types[0] ? String(types[0].id) : "");
  const [debut, setDebut] = useState("");
  const [fin, setFin] = useState("");
  const [jour, setJour] = useState("");
  const [entree, setEntree] = useState("");
  const [sortie, setSortie] = useState("");
  const [commentaire, setCommentaire] = useState("");
  const [erreur, setErreur] = useState<string | null>(null);
  const [envoi, setEnvoi] = useState(false);

  const type = types.find((t) => String(t.id) === typeId);
  const solde = type?.hasCounter ? soldes.find((s) => s.typeCode === type.code) : undefined;
  const jours = joursOuvres(debut, fin || debut);
  const datesInvalides = Boolean(debut && fin && fin < debut);
  const heuresInvalides = Boolean(entree && sortie && sortie <= entree);
  const problemeTeletravail = jour ? verifierJourTeletravail(jour, aujourdhui, teletravail) : null;

  async function envoyer(e: FormEvent) {
    e.preventDefault();
    setErreur(null);
    setEnvoi(true);
    try {
      if (nature === "ABSENCE") {
        await api.absences.request({
          typeId: Number(typeId),
          startDate: debut,
          endDate: fin || debut,
          reason: commentaire.trim() || undefined,
        });
        onEnvoye("Demande d'absence envoyée à votre manager.");
      } else if (nature === "TELETRAVAIL") {
        await api.telework.requestDay(jour);
        onEnvoye("Demande de télétravail envoyée à votre manager.");
      } else {
        await api.anomalies.requestCorrection({
          workDate: jour,
          proposedEntryAt: instant(jour, entree),
          proposedExitAt: instant(jour, sortie),
          reason: commentaire.trim(),
        });
        onEnvoye("Demande de correction envoyée à votre manager.");
      }
    } catch (err) {
      setErreur(messageErreurDemande(err));
    } finally {
      setEnvoi(false);
    }
  }

  const peutEnvoyer =
    nature === "ABSENCE"
      ? Boolean(typeId && debut && !datesInvalides)
      : nature === "TELETRAVAIL"
        ? Boolean(jour && !problemeTeletravail)
        : Boolean(jour && (entree || sortie) && !heuresInvalides && commentaire.trim());

  return (
    <Card titre="Nouvelle demande">
      <form className={styles.formulaire} onSubmit={envoyer} noValidate>
        <fieldset className={styles.choixNature}>
          <legend className={styles.legende}>Type de demande</legend>
          {(
            [
              ["ABSENCE", "Congé ou absence", "sun"],
              ["TELETRAVAIL", "Télétravail ponctuel", "house"],
              ["CORRECTION", "Correction de pointage", "clock"],
            ] as const
          ).map(([code, libelle, icone]) => (
            <label key={code} className={cn(styles.optionNature, nature === code && styles.optionActive)}>
              <input
                type="radio"
                name="nature"
                value={code}
                checked={nature === code}
                onChange={() => {
                  setNature(code);
                  setErreur(null);
                }}
              />
              <Icon name={icone} size={16} /> {libelle}
            </label>
          ))}
        </fieldset>

        {nature === "ABSENCE" ? (
          <div className={styles.grille}>
            <Select
              label="Type d'absence"
              required
              value={typeId}
              onChange={(e) => setTypeId(e.target.value)}
              options={types.map((t) => ({ value: String(t.id), label: t.label }))}
            />
            <Input label="Du" type="date" required value={debut} onChange={(e) => setDebut(e.target.value)} />
            <Input
              label="Au"
              type="date"
              value={fin}
              min={debut || undefined}
              onChange={(e) => setFin(e.target.value)}
              aide="Laisser vide pour une seule journée"
              erreur={datesInvalides ? "La date de fin doit être après la date de début." : undefined}
            />
          </div>
        ) : nature === "TELETRAVAIL" ? (
          <div className={styles.grille}>
            <Input
              label="Jour en télétravail"
              type="date"
              required
              value={jour}
              min={aujourdhui}
              onChange={(e) => setJour(e.target.value)}
              aide="Un seul jour, en plus de vos jours habituels"
              erreur={problemeTeletravail ?? undefined}
            />
          </div>
        ) : (
          <div className={styles.grille}>
            <Input label="Jour à corriger" type="date" required value={jour} onChange={(e) => setJour(e.target.value)} />
            <Input label="Heure d'arrivée" type="time" value={entree} onChange={(e) => setEntree(e.target.value)} />
            <Input
              label="Heure de départ"
              type="time"
              value={sortie}
              onChange={(e) => setSortie(e.target.value)}
              erreur={heuresInvalides ? "L'heure de départ doit être après l'heure d'arrivée." : undefined}
            />
          </div>
        )}

        {nature === "ABSENCE" && debut && !datesInvalides && (
          <p className={styles.estimation} aria-live="polite">
            <strong className={styles.mono}>{jours}</strong> jour{jours > 1 ? "s" : ""} ouvré{jours > 1 ? "s" : ""}
            {solde && (
              <>
                {" "}
                · solde {solde.label} : <strong className={styles.mono}>{solde.remainingDays} j</strong> → après
                validation : <strong className={styles.mono}>{solde.remainingDays - jours} j</strong>
              </>
            )}
          </p>
        )}

        {nature !== "TELETRAVAIL" && (
        <Input
          label={nature === "ABSENCE" ? "Commentaire" : "Motif"}
          required={nature === "CORRECTION"}
          value={commentaire}
          maxLength={500}
          onChange={(e) => setCommentaire(e.target.value)}
          aide={nature === "CORRECTION" ? "Ex. : oubli de pointage en partant" : "Facultatif, visible par votre manager"}
        />
        )}

        {erreur && (
          <p className={styles.erreur} role="alert">
            <Icon name="warning" size={16} /> {erreur}
          </p>
        )}

        <div className={styles.actionsFormulaire}>
          <Button type="submit" chargement={envoi} disabled={!peutEnvoyer}>
            Envoyer à mon manager
          </Button>
          <Button variant="secondaire" onClick={onAnnuler} disabled={envoi}>
            Annuler
          </Button>
        </div>
      </form>
    </Card>
  );
}
