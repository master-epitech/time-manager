"use client";

import { useEffect, useState, type FormEvent } from "react";
import { PageHeader } from "@/components/layout";
import { Button, Icon, Input } from "@/components/ui";
import { api, ApiError, type User } from "@/lib/api";
import { USE_MOCK_API } from "@/lib/api/config";
import { messageFor } from "@/lib/api/errors";
import { demarrerConnexionMicrosoft } from "@/lib/auth/microsoft";
import { LIBELLE_PROFIL } from "@/lib/auth/roles";
import { useSession } from "@/lib/auth/SessionProvider";
import { dateFr, LIBELLE_CONTRAT } from "@/lib/comptes";
import styles from "./page.module.css";

/** Longueur minimale d'un mot de passe (règle de sécurité du projet) */
const LONGUEUR_MIN = 12;

export function MonCompte() {
  const { session, deconnecter } = useSession();
  const me = session.statut === "connecte" ? session.me : null;
  const [responsable, setResponsable] = useState<string | null>(null);

  // Responsable de l'équipe (N+1), affiché à côté du nom de l'équipe
  useEffect(() => {
    const teamId = me?.user.teamId;
    if (!teamId) return;
    let actif = true;
    api.teams
      .list()
      .then(({ data }) => {
        const manager = data.find((e) => e.id === teamId)?.manager;
        if (actif && manager) setResponsable(`${manager.firstName} ${manager.lastName}`);
      })
      .catch(() => undefined); // information secondaire : l'écran reste utilisable sans
    return () => {
      actif = false;
    };
  }, [me?.user.teamId]);

  if (!me) return null;
  const { user } = me;
  const profils = me.profiles.filter((p) => p.isActive).map((p) => LIBELLE_PROFIL[p.profile.code]);

  return (
    <>
      <PageHeader
        titre="Mon compte"
        sousTitre="Informations, connexion et données personnelles"
        actions={
          <Button variant="secondaire" onClick={deconnecter} icone={<Icon name="logout" />}>
            Se déconnecter
          </Button>
        }
      />

      <div className={styles.grille}>
        <section className={styles.carte} aria-labelledby="mc-infos">
          <div className={styles.entete}>
            <h2 id="mc-infos" className={styles.titre}>
              Mes informations
            </h2>
            <span className={styles.discret}>Gérées par votre manager ou les RH</span>
          </div>
          <dl className={styles.infos}>
            <Info terme="Nom">
              {user.firstName} {user.lastName}
            </Info>
            <Info terme="Matricule">
              <span className={styles.mono}>{user.matricule}</span>
            </Info>
            <Info terme="Email professionnel">{user.email}</Info>
            {user.jobTitle && <Info terme="Poste">{user.jobTitle}</Info>}
            <Info terme="Équipe · responsable">
              {user.teamName ?? "Sans équipe"}
              {responsable && ` · ${responsable}`}
            </Info>
            <Info terme="Contrat">
              {LIBELLE_CONTRAT[user.contractType]} · depuis le {dateFr(user.hireDate)}
            </Info>
            <Info terme="Profils">{profils.join(", ")}</Info>
          </dl>
        </section>

        <section className={styles.carte} aria-labelledby="mc-secu">
          <h2 id="mc-secu" className={styles.titre}>
            Connexion et sécurité
          </h2>
          <ConnexionMicrosoft user={user} />
          {user.authProvider === "MICROSOFT" ? (
            <p className={styles.discret}>
              Votre connexion passe uniquement par Microsoft : le mot de passe se gère dans votre compte Microsoft.
            </p>
          ) : (
            <ChangementMotDePasse />
          )}
        </section>

        <section className={styles.carte} aria-labelledby="mc-rgpd">
          <h2 id="mc-rgpd" className={styles.titre}>
            Mes données personnelles
          </h2>
          <p>
            Vous pouvez demander la suppression de votre compte à votre manager ou aux RH. Après confirmation, vos
            données personnelles sont anonymisées ; les données de temps de travail sont conservées dans la limite des
            obligations légales.
          </p>
          <p className={styles.discret}>Aucune géolocalisation n&apos;est utilisée pour le pointage.</p>
        </section>
      </div>
    </>
  );
}

function Info({ terme, children }: { terme: string; children: React.ReactNode }) {
  return (
    <div className={styles.info}>
      <dt>{terme}</dt>
      <dd>{children}</dd>
    </div>
  );
}

/** État de la liaison avec le compte Microsoft de l'entreprise, et bouton pour la faire (TM-57) */
function ConnexionMicrosoft({ user }: { user: User }) {
  const lie = user.authProvider !== "PASSWORD" && user.invitationStatus === "ACCEPTED";
  const enAttente = user.authProvider !== "PASSWORD" && user.invitationStatus === "PENDING";
  const [erreur, setErreur] = useState<string | null>(null);

  async function lier() {
    setErreur(null);
    try {
      await demarrerConnexionMicrosoft("liaison"); // quitte la page vers Microsoft
    } catch (err) {
      setErreur(err instanceof ApiError ? err.message : messageFor("MICROSOFT_UNAVAILABLE"));
    }
  }

  return (
    <div className={styles.ligneMicrosoft}>
      <Icon name={lie ? "check" : "info"} />
      <div>
        <strong>{lie ? "Compte Microsoft lié" : enAttente ? "Invitation Microsoft envoyée" : "Compte Microsoft non lié"}</strong>
        <span className={styles.discret}>
          {lie
            ? `${user.email} · connexion en un clic`
            : enAttente
              ? "Acceptez l'invitation reçue par email pour activer la connexion Microsoft."
              : "Connexion par email et mot de passe."}
        </span>
        {!lie && !USE_MOCK_API && (
          <Button type="button" taille="s" variant="secondaire" onClick={lier}>
            Lier mon compte Microsoft
          </Button>
        )}
        {erreur && (
          <span className={styles.discret} role="alert">
            {erreur}
          </span>
        )}
      </div>
    </div>
  );
}

type Erreurs = { actuel?: string; nouveau?: string; confirmation?: string; global?: string };

/** Formulaire de changement de mot de passe : contrôles immédiats, l'API revérifie tout */
function ChangementMotDePasse() {
  const [actuel, setActuel] = useState("");
  const [nouveau, setNouveau] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [erreurs, setErreurs] = useState<Erreurs>({});
  const [envoi, setEnvoi] = useState(false);
  const [succes, setSucces] = useState(false);

  async function changer(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setSucces(false);
    const controles: Erreurs = {};
    if (!actuel) controles.actuel = "Saisissez votre mot de passe actuel.";
    if (nouveau.length < LONGUEUR_MIN) controles.nouveau = `${LONGUEUR_MIN} caractères minimum.`;
    else if (nouveau === actuel) controles.nouveau = "Choisissez un mot de passe différent de l'actuel.";
    if (confirmation !== nouveau) controles.confirmation = "Les deux mots de passe ne correspondent pas.";
    setErreurs(controles);
    if (Object.keys(controles).length > 0) return;

    setEnvoi(true);
    try {
      await api.auth.changePassword(actuel, nouveau);
      setActuel("");
      setNouveau("");
      setConfirmation("");
      setSucces(true);
    } catch (err) {
      // INVALID_CREDENTIALS : code renvoyé par l'API quand le mot de passe actuel est faux
      if (err instanceof ApiError && (err.code === "INVALID_CURRENT_PASSWORD" || err.code === "INVALID_CREDENTIALS")) {
        setErreurs({ actuel: messageFor("INVALID_CURRENT_PASSWORD") });
      }
      else if (err instanceof ApiError && err.code === "VALIDATION_ERROR" && Array.isArray(err.details)) {
        const detail = (err.details as { field?: string; message?: string }[]).find((d) => d.field === "newPassword");
        setErreurs(detail?.message ? { nouveau: detail.message } : { global: err.message });
      } else setErreurs({ global: err instanceof ApiError ? err.message : "Le changement a échoué. Réessayez." });
    } finally {
      setEnvoi(false);
    }
  }

  return (
    <form className={styles.formulaire} onSubmit={changer} noValidate>
      <h3 className={styles.sousTitre}>Changer de mot de passe</h3>
      <Input
        label="Mot de passe actuel"
        type="password"
        autoComplete="current-password"
        value={actuel}
        onChange={(e) => setActuel(e.target.value)}
        erreur={erreurs.actuel}
      />
      <Input
        label="Nouveau mot de passe"
        type="password"
        autoComplete="new-password"
        value={nouveau}
        onChange={(e) => setNouveau(e.target.value)}
        aide={`${LONGUEUR_MIN} caractères minimum.`}
        erreur={erreurs.nouveau}
      />
      <Input
        label="Confirmer le nouveau mot de passe"
        type="password"
        autoComplete="new-password"
        value={confirmation}
        onChange={(e) => setConfirmation(e.target.value)}
        erreur={erreurs.confirmation}
      />
      {erreurs.global && (
        <p className={styles.erreur} role="alert">
          <Icon name="warning" /> {erreurs.global}
        </p>
      )}
      {succes && (
        <p className={styles.succes} role="status">
          <Icon name="check" /> Mot de passe modifié. Il sera demandé à votre prochaine connexion.
        </p>
      )}
      <Button type="submit" chargement={envoi}>
        Changer le mot de passe
      </Button>
    </form>
  );
}
