"use client";

import { useEffect, useMemo, useState } from "react";
import { PageHeader } from "@/components/layout";
import { Badge, Button, Card, Icon, Input } from "@/components/ui";
import { api, ApiError } from "@/lib/api";
import { toutesLesPages } from "@/lib/api/pagination";
import type { Absence, CorrectionRequest, TeleworkPlan } from "@/lib/api/types";
import { useSession } from "@/lib/auth/SessionProvider";
import { cn } from "@/lib/cn";
import { signalerChangementCompteurs } from "@/lib/compteurs";
import {
  deciderEnLot,
  filtrerAValider,
  porteeDe,
  versDemandesAValider,
  type DemandeAValider,
  type FiltreAValider,
  type ResultatDecision,
} from "@/lib/validations";
import styles from "./page.module.css";

const FILTRES: { code: FiltreAValider; libelle: string }[] = [
  { code: "TOUS", libelle: "Toutes" },
  { code: "ABSENCE", libelle: "Congés et absences" },
  { code: "TELETRAVAIL", libelle: "Télétravail" },
  { code: "CORRECTION", libelle: "Corrections" },
];

/** Couleur et icône de chaque nature de demande */
const DOMAINE_NATURE = { ABSENCE: "conges", CORRECTION: "temps", TELETRAVAIL: "teletravail" } as const;

type Bilan = { action: "valider" | "refuser"; resultats: ResultatDecision[] };

export function AValider() {
  const { session } = useSession();
  const me = session.statut === "connecte" ? session.me : null;
  const fuseau = me?.organisation.timezone ?? "Europe/Paris";
  const porteeAbsences = me ? porteeDe(me.features, "ABSENCE_APPROVE") : null;
  const porteeCorrections = me ? porteeDe(me.features, "POINTAGE_CORRECT") : null;
  const porteeTeletravail = me ? porteeDe(me.features, "TELEWORK_VALIDATE") : null;

  const [donnees, setDonnees] = useState<{
    absences: Absence[];
    corrections: CorrectionRequest[];
    teletravail: TeleworkPlan[];
  } | null>(null);
  const [erreur, setErreur] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const [filtre, setFiltre] = useState<FiltreAValider>("TOUS");
  const [selection, setSelection] = useState<Set<string>>(new Set());
  const [confirmation, setConfirmation] = useState(false);
  const [refus, setRefus] = useState<{ demande: DemandeAValider; motif: string } | null>(null);
  const [enCours, setEnCours] = useState<string | null>(null);
  const [bilan, setBilan] = useState<Bilan | null>(null);

  useEffect(() => {
    if (!me) return;
    let actif = true;
    Promise.all([
      porteeAbsences
        ? toutesLesPages((page) => api.perimetre.absences({ scope: porteeAbsences, status: "EN_ATTENTE", page, pageSize: 100 }))
        : Promise.resolve([]),
      porteeCorrections
        ? toutesLesPages((page) =>
            api.perimetre.corrections({ scope: porteeCorrections, status: "EN_ATTENTE", page, pageSize: 100 }),
          )
        : Promise.resolve([]),
      porteeTeletravail
        ? toutesLesPages((page) =>
            api.perimetre.teletravail({ scope: porteeTeletravail, status: "EN_ATTENTE", page, pageSize: 100 }),
          )
        : Promise.resolve([]),
    ])
      .then(([absences, corrections, teletravail]) => {
        if (!actif) return;
        setDonnees({ absences, corrections, teletravail });
        setErreur(null);
      })
      .catch((e) => actif && setErreur(e instanceof ApiError ? e.message : "Impossible de charger les demandes."));
    return () => {
      actif = false;
    };
  }, [me, porteeAbsences, porteeCorrections, porteeTeletravail, version]);

  const demandes = useMemo(
    () => (donnees ? versDemandesAValider(donnees.absences, donnees.corrections, fuseau, donnees.teletravail) : []),
    [donnees, fuseau],
  );
  const visibles = filtrerAValider(demandes, filtre);
  const selectionnees = demandes.filter((d) => selection.has(d.id));
  const selectionnables = visibles.filter((d) => d.groupable);
  const toutCoche = selectionnables.length > 0 && selectionnables.every((d) => selection.has(d.id));

  function basculer(id: string) {
    setSelection((s) => {
      const suivante = new Set(s);
      if (suivante.has(id)) suivante.delete(id);
      else suivante.add(id);
      return suivante;
    });
  }

  function toutBasculer() {
    setSelection(toutCoche ? new Set() : new Set(selectionnables.map((d) => d.id)));
  }

  /** Envoie la décision au back pour chaque demande, puis recharge la liste */
  async function decider(action: "valider" | "refuser", cibles: DemandeAValider[], motif = "") {
    setEnCours(cibles.length === 1 ? cibles[0].id : "lot");
    setBilan(null);
    const resultats = await deciderEnLot(cibles, (d) => {
      if (d.nature === "ABSENCE") {
        return action === "valider" ? api.validations.approuverAbsence(d.id) : api.validations.refuserAbsence(d.id, motif);
      }
      if (d.nature === "TELETRAVAIL") {
        return action === "valider"
          ? api.validations.approuverTeletravail(d.id)
          : api.validations.refuserTeletravail(d.id, motif);
      }
      return action === "valider"
        ? api.validations.approuverCorrection(d.id)
        : api.validations.refuserCorrection(d.id, motif);
    });
    setBilan({ action, resultats });
    setSelection(new Set());
    setConfirmation(false);
    setRefus(null);
    setEnCours(null);
    setVersion((v) => v + 1);
    signalerChangementCompteurs();
  }

  const reussites = bilan?.resultats.filter((r) => r.ok).length ?? 0;
  const echecs = bilan?.resultats.filter((r) => !r.ok) ?? [];

  return (
    <>
      <PageHeader
        titre="À valider"
        sousTitre={
          donnees
            ? `${demandes.length} demande${demandes.length > 1 ? "s" : ""} en attente de votre décision`
            : "Demandes de votre équipe en attente de décision"
        }
        actions={
          selectionnees.length > 0 &&
          !confirmation && (
            <Button onClick={() => setConfirmation(true)}>Valider la sélection ({selectionnees.length})</Button>
          )
        }
      />

      {erreur && (
        <p className={styles.erreur} role="alert">
          <Icon name="warning" size={16} /> {erreur}
        </p>
      )}

      {bilan && (
        <div className={cn(styles.bilan, echecs.length > 0 && styles.bilanPartiel)} role="status">
          <p>
            <Icon name={echecs.length ? "warning" : "check"} size={16} />{" "}
            <strong>
              {reussites} demande{reussites > 1 ? "s" : ""} {bilan.action === "valider" ? "validée" : "refusée"}
              {reussites > 1 ? "s" : ""}
            </strong>
            {echecs.length > 0 && ` · ${echecs.length} non traitée${echecs.length > 1 ? "s" : ""} par le serveur`}
          </p>
          {echecs.length > 0 && (
            <ul>
              {echecs.map((r) => (
                <li key={r.demande.id}>
                  {r.demande.demandeur} · {r.demande.type} {r.demande.detail} : {r.message}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {confirmation && (
        <Card titre="Confirmer la validation">
          <p>
            Vous allez valider {selectionnees.length} demande{selectionnees.length > 1 ? "s" : ""} :
          </p>
          <ul className={styles.recap}>
            {selectionnees.map((d) => (
              <li key={d.id}>
                <strong>{d.demandeur}</strong> · {d.type} {d.detail}
              </li>
            ))}
          </ul>
          <p className={styles.discret}>Le serveur revérifie chaque demande (solde, périmètre) au moment de la validation.</p>
          <div className={styles.actions}>
            <Button chargement={enCours === "lot"} onClick={() => decider("valider", selectionnees)}>
              Confirmer ({selectionnees.length})
            </Button>
            <Button variant="secondaire" onClick={() => setConfirmation(false)} disabled={enCours === "lot"}>
              Annuler
            </Button>
          </div>
        </Card>
      )}

      <Card>
        <div className={styles.filtres} role="group" aria-label="Filtrer les demandes">
          {FILTRES.map(({ code, libelle }) => (
            <button
              key={code}
              type="button"
              className={cn(styles.filtre, filtre === code && styles.filtreActif)}
              aria-pressed={filtre === code}
              onClick={() => setFiltre(code)}
            >
              {libelle} · <span className={styles.mono}>{filtrerAValider(demandes, code).length}</span>
            </button>
          ))}
        </div>

        {!donnees && !erreur && (
          <p className={styles.discret} role="status">
            Chargement des demandes…
          </p>
        )}

        {donnees && visibles.length === 0 && (
          <p className={styles.vide}>
            <Icon name="check" size={16} /> Aucune demande en attente : tout est traité.
          </p>
        )}

        {visibles.length > 0 && (
          <div className={styles.cadreTableau}>
            <table className={styles.tableau}>
              <caption className={styles.horsEcran}>Demandes en attente</caption>
              <thead>
                <tr>
                  <th scope="col" className={styles.colCase}>
                    {selectionnables.length > 0 && (
                      <input
                        type="checkbox"
                        checked={toutCoche}
                        onChange={toutBasculer}
                        aria-label="Sélectionner toutes les absences affichées"
                      />
                    )}
                  </th>
                  <th scope="col">Demandeur</th>
                  <th scope="col">Type</th>
                  <th scope="col">Détail</th>
                  <th scope="col">Commentaire</th>
                  <th scope="col">Actions</th>
                </tr>
              </thead>
              <tbody>
                {visibles.map((d) => {
                  const refusOuvert = refus?.demande.id === d.id;
                  return (
                    <tr key={`${d.nature}-${d.id}`} className={cn(selection.has(d.id) && styles.selectionnee)}>
                      <td className={styles.colCase}>
                        {d.groupable && (
                          <input
                            type="checkbox"
                            checked={selection.has(d.id)}
                            onChange={() => basculer(d.id)}
                            aria-label={`Sélectionner la demande de ${d.demandeur}`}
                          />
                        )}
                      </td>
                      <th scope="row">{d.demandeur}</th>
                      <td>
                        <Badge domaine={DOMAINE_NATURE[d.nature]}>{d.type}</Badge>
                      </td>
                      <td className={styles.mono}>{d.detail}</td>
                      <td className={styles.discret}>{d.commentaire ?? "—"}</td>
                      <td>
                        {refusOuvert ? (
                          <form
                            className={styles.refus}
                            onSubmit={(e) => {
                              e.preventDefault();
                              if (refus.motif.trim()) decider("refuser", [d], refus.motif.trim());
                            }}
                          >
                            <Input
                              label="Motif du refus"
                              required
                              autoFocus
                              value={refus.motif}
                              maxLength={300}
                              onChange={(e) => setRefus({ demande: d, motif: e.target.value })}
                            />
                            <div className={styles.actions}>
                              <Button
                                type="submit"
                                variant="danger"
                                taille="s"
                                chargement={enCours === d.id}
                                disabled={!refus.motif.trim()}
                              >
                                Refuser
                              </Button>
                              <Button variant="discret" taille="s" onClick={() => setRefus(null)}>
                                Annuler
                              </Button>
                            </div>
                          </form>
                        ) : (
                          <div className={styles.actions}>
                            <Button
                              taille="s"
                              chargement={enCours === d.id}
                              disabled={enCours !== null}
                              onClick={() => decider("valider", [d])}
                              aria-label={`Valider la demande de ${d.demandeur}`}
                            >
                              Valider
                            </Button>
                            <Button
                              variant="secondaire"
                              taille="s"
                              disabled={enCours !== null}
                              onClick={() => setRefus({ demande: d, motif: "" })}
                              aria-label={`Refuser la demande de ${d.demandeur}`}
                            >
                              Refuser
                            </Button>
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <p className={styles.note}>
        Les corrections de pointage se traitent une par une · un refus demande toujours un motif · chaque décision
        est revérifiée et tracée par le serveur.
      </p>
    </>
  );
}
