"use client";

import { useSearchParams } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { PageHeader } from "@/components/layout";
import { Badge, Button, Card, Icon, type IconName } from "@/components/ui";
import { api, ApiError, type AbsenceType, type LeaveBalance } from "@/lib/api";
import type { Absence, CorrectionRequest, RequestStatus, TeleworkPlan } from "@/lib/api/types";
import { useSession } from "@/lib/auth/SessionProvider";
import { cn } from "@/lib/cn";
import {
  filtrerDemandes,
  LIBELLE_STATUT,
  messageErreurDemande,
  versDemandes,
  type Demande,
  type NatureDemande,
  type Onglet,
} from "@/lib/demandes";
import { jourIso } from "@/lib/temps";
import { FormulaireDemande } from "./FormulaireDemande";
import styles from "./page.module.css";

/** Couleur et icône de chaque nature de demande */
const DOMAINE_NATURE = { ABSENCE: "conges", CORRECTION: "temps", TELETRAVAIL: "teletravail" } as const;

const ICONE_STATUT: Record<RequestStatus, IconName> = { EN_ATTENTE: "clock", APPROUVEE: "check", REFUSEE: "warning" };

const ONGLETS: { code: Onglet; libelle: string }[] = [
  { code: "TOUTES", libelle: "Toutes" },
  { code: "EN_ATTENTE", libelle: "En attente" },
  { code: "TRAITEES", libelle: "Traitées" },
];

type Donnees = {
  absences: Absence[];
  corrections: CorrectionRequest[];
  soldes: LeaveBalance[];
  types: AbsenceType[];
  teletravail: TeleworkPlan[];
};

export function MesDemandes() {
  const { session } = useSession();
  const fuseau = session.statut === "connecte" ? session.me.organisation.timezone : "Europe/Paris";
  const annee = String(new Date().getFullYear());

  const [donnees, setDonnees] = useState<Donnees | null>(null);
  const [erreur, setErreur] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const [onglet, setOnglet] = useState<Onglet>("TOUTES");
  // « /demandes?nouvelle=1 » (depuis Mon planning) ouvre directement le formulaire ;
  // « ?nouvelle=teletravail » l'ouvre sur une demande de télétravail
  const parametres = useSearchParams();
  const [formulaireOuvert, setFormulaireOuvert] = useState(parametres.has("nouvelle"));
  const natureInitiale: NatureDemande = parametres.get("nouvelle") === "teletravail" ? "TELETRAVAIL" : "ABSENCE";
  const [message, setMessage] = useState<string | null>(null);
  const [annulation, setAnnulation] = useState<string | null>(null);

  useEffect(() => {
    let actif = true;
    Promise.all([
      api.absences.mine(),
      api.anomalies.myCorrections(),
      // Les soldes et les types servent au formulaire : leur échec n'empêche pas d'afficher la liste
      api.absences.myBalances(annee).catch(() => ({ data: [] as LeaveBalance[] })),
      api.absences.types().catch(() => ({ data: [] as AbsenceType[] })),
      api.telework.mine().catch(() => ({ data: [] as TeleworkPlan[] })),
    ])
      .then(([absences, corrections, soldes, types, teletravail]) => {
        if (!actif) return;
        setDonnees({
          absences: absences.data,
          corrections: corrections.data,
          soldes: soldes.data,
          types: types.data,
          teletravail: teletravail.data,
        });
        setErreur(null);
      })
      .catch((e) => actif && setErreur(e instanceof ApiError ? e.message : "Impossible de charger vos demandes."));
    return () => {
      actif = false;
    };
  }, [annee, version]);

  const demandes = useMemo(
    () => (donnees ? versDemandes(donnees.absences, donnees.corrections, fuseau, donnees.teletravail) : []),
    [donnees, fuseau],
  );
  const visibles = filtrerDemandes(demandes, onglet);

  function apresEnvoi(texte: string) {
    setFormulaireOuvert(false);
    setMessage(texte);
    setOnglet("TOUTES");
    setVersion((v) => v + 1);
  }

  async function annuler(demande: Demande) {
    setAnnulation(demande.id);
    setMessage(null);
    try {
      await api.absences.cancel(demande.id);
      setMessage("Demande annulée.");
      setVersion((v) => v + 1);
    } catch (e) {
      setErreur(messageErreurDemande(e));
    } finally {
      setAnnulation(null);
    }
  }

  return (
    <>
      <PageHeader
        titre="Mes demandes"
        sousTitre="Congés, absences, télétravail et corrections de pointage"
        actions={
          !formulaireOuvert && (
            <Button onClick={() => {
                setFormulaireOuvert(true);
                setMessage(null);
              }} disabled={!donnees}>
              + Nouvelle demande
            </Button>
          )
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

      {donnees && donnees.soldes.length > 0 && (
        <section className={styles.soldes} aria-label={`Soldes de congés ${annee}`}>
          {donnees.soldes.map((s) => (
            <div key={s.typeCode} className={styles.solde}>
              <span className={styles.libelle}>
                <Icon name="sun" size={16} /> {s.label} · {s.period}
              </span>
              <span className={styles.valeur}>
                {s.remainingDays} <span className={styles.unite}>j restants</span>
              </span>
              <span className={styles.discret}>
                {s.usedDays} j pris sur {s.totalDays}
              </span>
            </div>
          ))}
        </section>
      )}

      {formulaireOuvert && donnees && (
        <FormulaireDemande
          types={donnees.types}
          soldes={donnees.soldes}
          teletravail={donnees.teletravail}
          natureInitiale={natureInitiale}
          aujourdhui={jourIso(new Date(), fuseau)}
          onEnvoye={apresEnvoi}
          onAnnuler={() => setFormulaireOuvert(false)}
        />
      )}

      <Card>
        <div className={styles.onglets} role="group" aria-label="Filtrer les demandes">
          {ONGLETS.map(({ code, libelle }) => (
            <button
              key={code}
              type="button"
              className={cn(styles.onglet, onglet === code && styles.ongletActif)}
              aria-pressed={onglet === code}
              onClick={() => setOnglet(code)}
            >
              {libelle} · <span className={styles.mono}>{filtrerDemandes(demandes, code).length}</span>
            </button>
          ))}
        </div>

        {!donnees && !erreur && (
          <p className={styles.discret} role="status">
            Chargement de vos demandes…
          </p>
        )}

        {donnees && visibles.length === 0 && (
          <p className={styles.vide}>
            {onglet === "EN_ATTENTE"
              ? "Aucune demande en attente."
              : "Aucune demande pour le moment. Utilisez « Nouvelle demande » pour poser un congé, demander un jour de télétravail ou corriger un pointage."}
          </p>
        )}

        {visibles.length > 0 && (
          <div className={styles.cadreTableau}>
            <table className={styles.tableau}>
              <caption className={styles.horsEcran}>Mes demandes</caption>
              <thead>
                <tr>
                  <th scope="col">Type</th>
                  <th scope="col">Détail</th>
                  <th scope="col">Commentaire</th>
                  <th scope="col">Statut</th>
                  <th scope="col">
                    <span className={styles.horsEcran}>Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {visibles.map((d) => (
                  <tr key={`${d.nature}-${d.id}`}>
                    <th scope="row">
                      <Badge domaine={DOMAINE_NATURE[d.nature]}>{d.type}</Badge>
                    </th>
                    <td className={styles.mono}>{d.detail}</td>
                    <td className={styles.discret}>{d.commentaire ?? "—"}</td>
                    <td>
                      <span className={cn(styles.statut, styles[d.statut])}>
                        <Icon name={ICONE_STATUT[d.statut]} size={14} />
                        {LIBELLE_STATUT[d.statut]}
                      </span>
                    </td>
                    <td>
                      {d.annulable && (
                        <Button
                          variant="discret"
                          taille="s"
                          chargement={annulation === d.id}
                          onClick={() => annuler(d)}
                          aria-label={`Annuler la demande ${d.type} du ${d.detail}`}
                        >
                          Annuler
                        </Button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <p className={styles.note}>
        Le nombre de jours et les soldes sont calculés par le serveur. Aucun justificatif n&apos;est déposé dans
        l&apos;application.
      </p>
    </>
  );
}
