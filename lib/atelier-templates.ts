// Atelier template gallery — the 8 original Atelier Kiggundu templates,
// copied verbatim from the Atelier project (data/templates/*.json),
// plus 20 CV and portfolio templates (A4 portrait and landscape,
// Dec 2026) built from the client's reference designs.
// The 50 SANAA PDF templates (lib/pdf-templates.ts) were deleted on
// Kabeya's decision (8 Nov 2026): he will create new ones himself.
// A user's own saved designs can also be saved as templates
// ("Mes modèles") — those live in R2, not here.

import a4Poster from "./atelier-templates/a4-poster.json";
import communityFlyer from "./atelier-templates/community-flyer.json";
import creativeResume from "./atelier-templates/creative-resume.json";
import gardenInvitation from "./atelier-templates/garden-invitation.json";
import instagramPost from "./atelier-templates/instagram-post.json";
import instagramStory from "./atelier-templates/instagram-story.json";
import makersBusinessCard from "./atelier-templates/makers-business-card.json";
import studioPresentation from "./atelier-templates/studio-presentation.json";
import cvMinimalisteBeige from "./atelier-templates/cv-minimaliste-beige.json";
import cvNoirBlancLuxe from "./atelier-templates/cv-noir-blanc-luxe.json";
import cvBordeauxPoudre from "./atelier-templates/cv-bordeaux-poudre.json";
import cvBrochureCouleur from "./atelier-templates/cv-brochure-couleur.json";
import cvEditorialLivre from "./atelier-templates/cv-editorial-livre.json";
import cvMinimalistePaysage from "./atelier-templates/cv-minimaliste-paysage.json";
import cvLuxePaysage from "./atelier-templates/cv-luxe-paysage.json";
import cvBordeauxPaysage from "./atelier-templates/cv-bordeaux-paysage.json";
import cvCouleurPaysage from "./atelier-templates/cv-couleur-paysage.json";
import cvEditorialPaysage from "./atelier-templates/cv-editorial-paysage.json";
import portfolioMinimaliste from "./atelier-templates/portfolio-minimaliste.json";
import portfolioNoirBlanc from "./atelier-templates/portfolio-noir-blanc.json";
import portfolioBordeaux from "./atelier-templates/portfolio-bordeaux.json";
import portfolioBrochureCouleur from "./atelier-templates/portfolio-brochure-couleur.json";
import portfolioEditorial from "./atelier-templates/portfolio-editorial.json";
import portfolioMinimalistePaysage from "./atelier-templates/portfolio-minimaliste-paysage.json";
import portfolioLuxePaysage from "./atelier-templates/portfolio-luxe-paysage.json";
import portfolioBordeauxPaysage from "./atelier-templates/portfolio-bordeaux-paysage.json";
import portfolioCouleurPaysage from "./atelier-templates/portfolio-couleur-paysage.json";
import portfolioEditorialPaysage from "./atelier-templates/portfolio-editorial-paysage.json";

export type AtelierObject = Record<string, unknown>;

export type AtelierPage = {
  width: number;
  height: number;
  background?: string;
  objects?: AtelierObject[];
  name?: string;
  physicalWidthMm?: number;
  physicalHeightMm?: number;
};

export type AtelierDocument = {
  id: string;
  name: string;
  category?: string;
  width: number;
  height: number;
  background?: string;
  objects?: AtelierObject[];
  pages: AtelierPage[];
  version?: number;
  physicalWidthMm?: number;
  physicalHeightMm?: number;
};

export const ATELIER_TEMPLATES: AtelierDocument[] = [
  a4Poster,
  communityFlyer,
  creativeResume,
  gardenInvitation,
  instagramPost,
  instagramStory,
  makersBusinessCard,
  studioPresentation,
  cvMinimalisteBeige,
  cvNoirBlancLuxe,
  cvBordeauxPoudre,
  cvBrochureCouleur,
  cvEditorialLivre,
  cvMinimalistePaysage,
  cvLuxePaysage,
  cvBordeauxPaysage,
  cvCouleurPaysage,
  cvEditorialPaysage,
  portfolioMinimaliste,
  portfolioNoirBlanc,
  portfolioBordeaux,
  portfolioBrochureCouleur,
  portfolioEditorial,
  portfolioMinimalistePaysage,
  portfolioLuxePaysage,
  portfolioBordeauxPaysage,
  portfolioCouleurPaysage,
  portfolioEditorialPaysage,
].map((t) => t as unknown as AtelierDocument);

export function atelierTemplateById(id: string): AtelierDocument | null {
  return ATELIER_TEMPLATES.find((t) => t.id === id) ?? null;
}
