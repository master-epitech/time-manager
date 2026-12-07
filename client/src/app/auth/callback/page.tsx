import type { Metadata } from "next";
import styles from "../../connexion/page.module.css";
import { RetourMicrosoft } from "./RetourMicrosoft";

export const metadata: Metadata = { title: "Connexion Microsoft · Time Manager" };

/** Page de retour de Microsoft après connexion (redirect URI enregistrée dans Entra ID) */
export default function CallbackMicrosoftPage() {
  return (
    <main className={styles.page}>
      <div className={styles.carte}>
        <div className={styles.marque}>
          <span className={styles.logo} aria-hidden="true">
            TM
          </span>
          <span>Time Manager</span>
        </div>
        <h1 className={styles.titre}>Connexion Microsoft</h1>
        <RetourMicrosoft />
      </div>
    </main>
  );
}
