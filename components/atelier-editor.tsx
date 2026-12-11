// Atelier editor hosted inside SANAA — the Atelier Kiggundu Fabric.js
// editor (public/atelier/editor.js, local Fabric.js bundle) rendered
// with the SANAA theme, owner-only, with the user's own artworks
// available as images ("Mes œuvres" tab). The editor script is vanilla
// JS: this component renders its DOM (same ids as Atelier's editor.html),
// loads the scripts in order, then calls window.AtelierEditor.init().
// All errors are shown inline, never window.alert.
// `standalone` renders the editor as its own full-viewport page
// (no platform shell): the editor shell fills the whole viewport,
// edge to edge, with no bar above it. Saved designs live in the
// editor's own "Designs" tab (left rail, rendered by editor.js),
// not in a bar above the editor.

"use client";

import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import Script from "next/script";
import BrandLogo from "@/components/brand-logo";
import "./atelier-editor.css";

type ArtworkRef = { id: string; title: string; imageUrl: string };

declare global {
  interface Window {
    EDITOR_CONFIG?: {
      projectId: string;
      templateId: string;
      artworks: ArtworkRef[];
      // Nouveau design via la boite « Creer un design » de l'accueil
      // (?new=1&w=…&h=…&bg=…&name=…) : bornes et validees dans editor.js.
      newWidth?: number;
      newHeight?: number;
      newBackground?: string;
      newName?: string;
    };
    AtelierEditor?: { init: () => void; destroy: () => void; openSizePresets?: () => void };
    fabric?: unknown;
  }
}

export default function AtelierEditor({ artworks, standalone }: { artworks: ArtworkRef[]; standalone?: boolean }) {
  const searchParams = useSearchParams();
  const projectId = searchParams.get("project") ?? "";
  const templateId = searchParams.get("template") ?? "";
  // Parametres de creation d'un design vierge (boite « Creer un design »
  // de l'accueil) : dimensions en px, couleur de fond, nom. Sans eux,
  // l'editeur ouvre la page carree 1080x1080 blanche comme avant.
  const newWidthParam = searchParams.get("w");
  const newHeightParam = searchParams.get("h");
  const parsedNewWidth = newWidthParam === null ? NaN : Number(newWidthParam);
  const parsedNewHeight = newHeightParam === null ? NaN : Number(newHeightParam);
  const newWidth = Number.isFinite(parsedNewWidth) ? parsedNewWidth : undefined;
  const newHeight = Number.isFinite(parsedNewHeight) ? parsedNewHeight : undefined;
  const newBackground = searchParams.get("bg") ?? "";
  const newName = searchParams.get("name") ?? "";

  const [fabricReady, setFabricReady] = useState(false);
  const [editorReady, setEditorReady] = useState(false);
  const [scriptError, setScriptError] = useState<string | null>(null);
  const initedRef = useRef(false);

  // Retour sur la page (remontage du composant) : les scripts sont
  // deja charges et leur onLoad ne se redeclenche pas toujours. Si
  // les globaux existent deja, l'editeur est pret immediatement,
  // sinon le canvas resterait blanc sans erreur.
  useEffect(() => {
    if (typeof window.fabric !== "undefined") setFabricReady(true);
    if (typeof window.AtelierEditor?.init === "function") setEditorReady(true);
  }, []);

  // The editor script reads this at init.
  useEffect(() => {
    window.EDITOR_CONFIG = { projectId, templateId, artworks, newWidth, newHeight, newBackground, newName };
  }, [projectId, templateId, artworks, newWidth, newHeight, newBackground, newName]);

  useEffect(() => {
    if (!fabricReady || !editorReady || initedRef.current) return;
    if (typeof window.AtelierEditor?.init !== "function") {
      setScriptError("L’éditeur n’a pas pu démarrer (script introuvable).");
      return;
    }
    window.EDITOR_CONFIG = { projectId, templateId, artworks, newWidth, newHeight, newBackground, newName };
    initedRef.current = true;
    window.AtelierEditor.init();
  }, [fabricReady, editorReady, projectId, templateId, artworks, newWidth, newHeight, newBackground, newName]);

  useEffect(
    () => () => {
      window.AtelierEditor?.destroy();
      initedRef.current = false;
    },
    [],
  );

  return (
    <div className={standalone ? "atelier-scope atelier-standalone" : "atelier-scope"}>
      <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Manrope:wght@400;500;600;700;800&display=swap" />
      <Script src="/vendor/fabric.min.js" strategy="afterInteractive" onLoad={() => setFabricReady(true)} onError={() => setScriptError("Fabric.js n’a pas pu être chargé.")} />
      <Script src="/atelier/editor.js" strategy="afterInteractive" onLoad={() => setEditorReady(true)} onError={() => setScriptError("Le script de l’éditeur n’a pas pu être chargé.")} />

      {scriptError ? <p className="atelier-error" role="alert">{scriptError}</p> : null}

      <div className="editor-shell">
        <header className="editor-topbar">
          {/* Mobile (Canva) : retour vers la page d'accueil Atelier. */}
          <a className="editor-back" href="/tools/portfolio-pdf" title="Retour à l'accueil Atelier" aria-label="Retour à l'accueil Atelier">←</a>
          <a className="editor-brand" href="/" title="Retour à l'accueil">
            <BrandLogo variant="horizontal" height={48} />
          </a>
          <div className="top-divider" />
          <div className="project-title-wrap">
            <input id="project-name" defaultValue="Design sans titre" aria-label="Nom du projet" />
            <span id="save-status">Modifications non enregistrées</span>
          </div>
          <div className="top-actions">
            <button className="icon-button" id="undo" title="Annuler (Ctrl+Z)" aria-label="Annuler">↶</button>
            <button className="icon-button" id="redo" title="Rétablir (Ctrl+Y)" aria-label="Rétablir">↷</button>
            <span className="top-divider" />
            <button className="icon-button" id="zoom-out" title="Réduire">−</button>
            <span className="zoom-label" id="zoom-label">100%</span>
            <button className="icon-button" id="zoom-in" title="Agrandir">+</button>
            <button className="zoom-fit" id="zoom-fit">Ajuster</button>
            <span className="dimensions" id="dimensions" />
            <button className="button button-save" id="save-project">Enregistrer</button>
            <div className="export-wrap">
              <button className="button button-dark" id="export-button">Exporter <span>⌄</span></button>
              <div className="export-menu" id="export-menu">
                <button data-format="pdf">PDF haute qualité <small>Vectoriel · multi-pages · impression</small></button>
                <button data-format="pdf-balanced">PDF équilibré <small>Qualité 82 · écran et partage</small></button>
                <button data-format="pdf-light">PDF léger <small>Qualité 72 · envoi facile</small></button>
                <button data-format="pdf-xlight">PDF très léger <small>Qualité 62 · mail</small></button>
                <button data-format="pdf-minimal">PDF minimal <small>Qualité 52 · WhatsApp</small></button>
                <button data-format="jpg">Image JPG <small>Instantané · 300 DPI</small></button>
                <button data-format="png">Image PNG <small>Instantané · fond transparent possible</small></button>
              </div>
            </div>
          </div>
        </header>
        <main className="editor-layout">
          <aside className="left-rail">
            <button className="tool-tab" data-tab="designs"><span>▤</span>Designs</button>
            <button className="tool-tab active" data-tab="templates"><span>▧</span>Modèles</button>
            <button className="tool-tab" data-tab="elements"><span>◈</span>Éléments</button>
            <button className="tool-tab" data-tab="text"><span>T</span>Texte</button>
            <button className="tool-tab" data-tab="photos"><span>▧</span>Photos</button>
            <button className="tool-tab" data-tab="uploads"><span>↑</span>Importer</button>
            <button className="tool-tab" data-tab="artworks"><span>▦</span>Œuvres</button>
            <button className="tool-tab" data-tab="background"><span>◒</span>Fond</button>
            <div className="rail-bottom"><button className="tool-tab" id="add-page"><span>⊞</span>Page +</button></div>
          </aside>
          <aside className="left-panel" id="left-panel">
            <div className="sheet-handle" id="panel-handle" aria-hidden="true" />
            <div className="panel-heading">
              <div><p className="eyebrow" id="panel-kicker">COMMENCER</p><h2 id="panel-title">Modèles</h2></div>
              <button id="panel-close" className="icon-button" title="Fermer">×</button>
            </div>
            <div id="panel-content" className="panel-content" />
          </aside>
          <section className="workspace" id="workspace">
            <div className="workspace-toolbar">
              <button id="grid-toggle" className="subtle-button">▦ Grille</button>
              <button id="safe-toggle" className="subtle-button">□ Marges</button>
              <button id="rules-toggle" className="subtle-button" title="Règles et repères">▤ Règles</button>
              <button id="clear-guides" className="subtle-button" hidden>Effacer les repères</button>
              <span className="workspace-hint">Glissez pour déplacer · Maj-clic pour sélectionner plusieurs</span>
            </div>
            <div className="canvas-viewport" id="canvas-viewport">
              <div className="canvas-wrap" id="canvas-wrap">
                <canvas id="design-canvas" />
                <div className="safe-margin" id="safe-margin" />
                <div className="grid-overlay" id="grid-overlay" />
              </div>
            </div>
            <div className="add-page-row">
              <button id="add-page-bar" className="page-action primary" title="Ajouter une page"><span aria-hidden="true">＋</span><span className="page-action-label">Ajouter une page</span></button>
            </div>
            <div className="pages-bar">
              <button id="prev-page" className="icon-button" title="Page précédente">‹</button>
              <div id="page-list" className="page-list" />
              <button id="next-page" className="icon-button" title="Page suivante">›</button>
              <span className="bar-divider" aria-hidden="true" />
              <button id="duplicate-page" className="page-action" title="Dupliquer la page"><span aria-hidden="true">⧉</span><span className="page-action-label">Dupliquer la page</span></button>
              <button id="rename-page" className="icon-button" title="Renommer la page">✎</button>
              <button id="move-page-left" className="icon-button" title="Déplacer la page à gauche">←</button>
              <button id="move-page-right" className="icon-button" title="Déplacer la page à droite">→</button>
              <button id="delete-page" className="icon-button" title="Supprimer la page">×</button>
            </div>
            <div className="editor-bottombar">
              <button id="zoom-out-bottom" className="icon-button" title="Réduire" aria-label="Réduire">−</button>
              <input type="range" id="zoom-slider" className="zoom-slider" min="12" max="250" defaultValue="100" aria-label="Zoom" />
              <button id="zoom-in-bottom" className="icon-button" title="Agrandir" aria-label="Agrandir">+</button>
              <span className="zoom-value" id="zoom-label-bottom">100%</span>
              <button id="zoom-fit-bottom" className="zoom-fit">Ajuster</button>
              <span className="page-count" id="page-count">Pages 1/1</span>
            </div>
          </section>
          <aside className="properties-panel">
            <div className="sheet-handle" id="properties-handle" aria-hidden="true" />
            <div className="properties-heading">
              <div><p className="eyebrow">PERSONNALISER</p><h2 id="properties-title">Page</h2></div>
              <span className="selection-dot" />
              {/* Mobile (Canva) : ferme la feuille des proprietes. */}
              <button id="properties-close" className="icon-button" title="Fermer" aria-label="Fermer">×</button>
            </div>
            <div id="properties-content" className="properties-content" />
            <div id="layers-section" className="layers-section" />
          </aside>
        </main>
      </div>
      <input type="file" id="file-input" accept=".jpg,.jpeg,.png,.webp,.svg,image/jpeg,image/png,image/webp,image/svg+xml" hidden />
      <div id="toast" className="toast" role="status" aria-live="polite" />
    </div>
  );
}
