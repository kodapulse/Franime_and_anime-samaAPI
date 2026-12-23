import type { Metadata } from "next";
import type { ReactNode } from "react";
import "./globals.css";

export const metadata: Metadata = {
  title: "AniCLI Web — catalogue FRAnime en VF / VOSTFR",
  description:
    "Portage web du fork Ani-CLI-Multiling : tout le catalogue FRAnime, saisons, numérotation globale des épisodes et lecture VF/VOSTFR.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="fr">
      <body className="bg-[#040711] text-slate-200 antialiased">{children}</body>
    </html>
  );
}
