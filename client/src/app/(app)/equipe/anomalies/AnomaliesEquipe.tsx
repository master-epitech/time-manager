"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { PageHeader } from "@/components/layout";
import { Button, Card, Icon, Input, Select } from "@/components/ui";
import { api, ApiError, type Anomaly } from "@/lib/api";
import { toutesLesPages } from "@/lib/api/pagination";
import { useSession } from "@/lib/auth/SessionProvider";
import { cn } from "@/lib/cn";
import { signalerChangementCompteurs } from "@/lib/compteurs";
import {
  debutPeriode,
  filtrerLignes,
  libelleType,
  versLignes,
  type EtatFiltre,
  type LigneAnomalie,
  type PeriodeFiltre,
} from "@/lib/anomalies";
import { messageErreurDemande, jourMois } from "@/lib/demandes";
import { jourIso } from "@/lib/temps";
import { porteeDe } from "@/lib/validations";
import styles from "./page.module.css";

const PERIODES: { value: PeriodeFiltre; label: string }[] = [
  { value: "30_JOURS", label: "30 derniers jours" },
  { value: "SEMAINE", label: "Cette semaine" },
  { value: "TOUT", label: "Tout l'historique" },
];

const JOURS = ["Dim.", "Lun.", "Mar.", "Mer.", "Jeu.", "Ven.", "Sam."];
const dateCourte = (jour: string) => `${JOURS[new Date(`${jour}T12:00:00Z`).getUTCDay()]} ${jourMois(jour)}`;

export function AnomaliesEquipe() {
  const { session } = useSession();
  const me = session.statut === "connecte" ? session.me : null;
  const portee = me ? porteeDe(me.features, "ANOMALY_MANAGE") : null;
  const aujourdhui = jourIso(new Date(), me?.organisation.timezone);

  const [anomalies, setAnomalies] = useState<Anomaly[] | null>(null);
  const [erreur, setErreur] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const [etat, setEtat] = useState<EtatFiltre>("OUVERTES");
  const [type, setType] = useState("");
  const [periode, setPeriode] = useState<PeriodeFiltre>("30_JOURS");
  const [classement, setClassement] = useState<{ ligne: LigneAnomalie; commentaire: string } | null>(null);
  const [envoi, setEnvoi] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    if (!portee) return;
    let actif = true;
    toutesLesPages((page) => api.perimetre.anomalies({ scope: portee, page, pageSize: 100 }))
      .then((data) => {
        if (!actif) return;
        setAnomalies(data);
        setErreur(null);
      })
      .catch((e) => actif && setErreur(e instanceof ApiError ? e.message : "Impossible de charger les anomalies."));
    return () => {
      actif = false;
    };
  }, [portee, version]);

  const lignes = useMemo(() => versLignes(anomalies ?? []), [anomalies]);
  const depuis = debutPeriode(periode, aujourdhui);
  const visibles = filtrerLignes(lignes, { etat, type, depuis });
  const ouvertes = filtrerLignes(lignes, { etat: "OUVERTES", type: "", depuis: null });
  const aTraiter = ouvertes.filter((l) => l.niveau === "A_TRAITER").length;
  const types = [...new Set(lignes.map((l) => l.type))].sort();

  async function classer() {
    if (!classement?.commentaire.trim()) return;
    setEnvoi(true);
    try {
      await api.validations.classerAnomalie(classement.ligne.id, classement.commentaire.trim());
      setMessage(`Anomalie de ${classement.ligne.employe} classée.`);
      setClassement(null);
      setVersion((v) => v + 1);
      signalerChangementCompteurs();
    } catch (e) {
      setErreur(messageErreurDemande(e));
    } finally {
      setEnvoi(false);
    }
  }

  return (
    <>
      <PageHeader
        titre="Anomalies"
        sousTitre={
          anomalies
            ? `${aTraiter} à traiter · ${ouvertes.length - aTraiter} information${ouvertes.length - aTraiter > 1 ? "s" : ""}`
            : "Pointages incomplets, absences à justifier et situations inhabituelles"
        }
      />

      {message && (
        <p className={styles.succes} role="status">
          <Icon name="check" size={16} /> {message}
        </p>
      )}
      {erreur && (
        <p className={styles.erreur} role="alert">
          <Icon name="warning" size={16} /> {erreur}
        </p>
      )}
      {me && !portee && (
        <p className={styles.erreur} role="alert">
          <Icon name="warning" size={16} /> Votre profil ne permet pas de traiter les anomalies.
        </p>
      )}

      <Card>
        <div className={styles.filtres}>
          <div className={styles.etats} role="group" aria-label="État des anomalies">
            {(
              [
                ["OUVERTES", "Ouvertes"],
                ["TRAITEES", "Traitées"],
              ] as const
            ).map(([code, libelle]) => (
              <button
                key={code}
                type="button"
                className={cn(styles.etat, etat === code && styles.etatActif)}
                aria-pressed={etat === code}
                onClick={() => setEtat(code)}
              >
                {libelle}
              </button>
            ))}
          </div>
          <Select
            label="Type"
            value={type}
            onChange={(e) => setType(e.target.value)}
            options={[{ value: "", label: "Tous" }, ...types.map((t) => ({ value: t, label: libelleType(t) }))]}
          />
          <Select
            label="Période"
            value={periode}
            onChange={(e) => setPeriode(e.target.value as PeriodeFiltre)}
            options={PERIODES}
          />
        </div>

        <p className={styles.legende}>
          <span className={cn(styles.niveau, styles.A_TRAITER)}>
            <Icon name="warning" size={14} /> À traiter
          </span>{" "}
          les heures sont fausses ou manquantes ·{" "}
          <span className={cn(styles.niveau, styles.INFORMATION)}>
            <Icon name="info" size={14} /> Information
          </span>{" "}
          situation inhabituelle, heures justes
        </p>

        {portee && !anomalies && !erreur && (
          <p className={styles.discret} role="status">
            Chargement des anomalies…
          </p>
        )}

        {anomalies && visibles.length === 0 && (
          <p className={styles.vide}>
            <Icon name="check" size={16} />
            {etat === "OUVERTES" ? "Aucune anomalie ouverte sur la période." : "Aucune anomalie traitée sur la période."}
          </p>
        )}

        {visibles.length > 0 && (
          <div className={styles.cadreTableau}>
            <table className={styles.tableau}>
              <caption className={styles.horsEcran}>Anomalies de l&apos;équipe</caption>
              <thead>
                <tr>
                  <th scope="col">Niveau</th>
                  <th scope="col">Employé</th>
                  <th scope="col">Anomalie</th>
                  <th scope="col">Date</th>
                  <th scope="col">Actions</th>
                </tr>
              </thead>
              <tbody>
                {visibles.map((l) => (
                  <tr key={l.id}>
                    <td>
                      <span className={cn(styles.niveau, styles[l.niveau])}>
                        <Icon name={l.niveau === "A_TRAITER" ? "warning" : "info"} size={14} />
                        {l.niveau === "A_TRAITER" ? "À traiter" : "Information"}
                      </span>
                    </td>
                    <th scope="row">{l.employe}</th>
                    <td>
                      <strong>{l.libelle}</strong>
                      {l.detail && <span className={styles.discret}> · {l.detail}</span>}
                      {l.justification && (
                        <span className={styles.justification}>
                          Justification reçue : « {l.justification} » → voir{" "}
                          <Link href="/equipe/a-valider">À valider</Link>
                        </span>
                      )}
                    </td>
                    <td className={styles.mono}>{dateCourte(l.jour)}</td>
                    <td>
                      {l.ouverte ? (
                        <Button
                          variant="secondaire"
                          taille="s"
                          onClick={() => {
                            setClassement({ ligne: l, commentaire: "" });
                            setMessage(null);
                          }}
                          aria-label={`Classer l'anomalie de ${l.employe} du ${jourMois(l.jour)}`}
                        >
                          Classer
                        </Button>
                      ) : (
                        <span className={styles.discret}>Traitée</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {classement && (
        <Card titre="Classer l'anomalie">
          <form
            className={styles.formulaire}
            onSubmit={(e) => {
              e.preventDefault();
              classer();
            }}
          >
            <p>
              <strong>{classement.ligne.employe}</strong> · {classement.ligne.libelle} du {jourMois(classement.ligne.jour)}
            </p>
            <Input
              label="Commentaire"
              required
              autoFocus
              maxLength={300}
              value={classement.commentaire}
              onChange={(e) => setClassement({ ...classement, commentaire: e.target.value })}
              aide="Ex. : oubli confirmé avec l'employé, correction validée"
            />
            <div className={styles.actions}>
              <Button type="submit" chargement={envoi} disabled={!classement.commentaire.trim()}>
                Classer l&apos;anomalie
              </Button>
              <Button variant="secondaire" onClick={() => setClassement(null)} disabled={envoi}>
                Annuler
              </Button>
            </div>
          </form>
        </Card>
      )}

      <p className={styles.note}>
        Pour corriger des heures, l&apos;employé envoie une demande de correction (Mes demandes) que vous validez dans
        « À valider ». Classer une anomalie la marque comme traitée, avec votre commentaire.
      </p>
    </>
  );
}
