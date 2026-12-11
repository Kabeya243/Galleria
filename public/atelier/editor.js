(() => {
  "use strict";
  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
  const toast = (message, error = false) => {
    const node = $("#toast"); node.textContent = message; node.className = `toast show${error ? " error" : ""}`;
    window.setTimeout(() => node.classList.remove("show"), 2800);
  };
  const escapeHTML = (value) => String(value ?? "").replace(/[&<>"']/g, (char) => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[char]));
  const palette = ["#ffffff","#f5f2ec","#f0e2cd","#d9e3d8","#293f39","#c86643","#e9c778","#6a6488","#d9e8ed","#202623"];
  const samples = [["#f1d0b1","#c86643","#f5eddb"],["#f0e2cd","#42584b","#f6d69a"],["#d9e3d8","#b8644d","#293f39"],["#e6d9e7","#685377","#f4e7d4"],["#d4e4eb","#315e68","#e4c477"],["#f2e7cb","#9f583f","#343b34"],["#e2e8de","#527264","#e8ba73"],["#293f39","#c86643","#f5eddb"]];
  // Tailles prédéfinies (façon Photoshop) pour « Créer votre format ».
  // Dimensions en portrait ; l'orientation Paysage les inverse à l'usage.
  const SIZE_PRESETS = [
    { id:"print", label:"Impression", presets:[
      {name:"A0",w:841,h:1189,unit:"mm"},{name:"A1",w:594,h:841,unit:"mm"},
      {name:"A2",w:420,h:594,unit:"mm"},{name:"A3",w:297,h:420,unit:"mm"},
      {name:"A4",w:210,h:297,unit:"mm"},{name:"A5",w:148,h:210,unit:"mm"},
      {name:"A6",w:105,h:148,unit:"mm"},{name:"B4",w:250,h:353,unit:"mm"},
      {name:"B5",w:176,h:250,unit:"mm"},{name:"B6",w:125,h:176,unit:"mm"},
      {name:"Letter",w:216,h:279,unit:"mm"},{name:"Legal",w:216,h:356,unit:"mm"},
      {name:"Tabloïd",w:279,h:432,unit:"mm"},{name:"Carte postale",w:100,h:150,unit:"mm"},
      {name:"Carte de visite",w:85,h:55,unit:"mm"},
    ]},
    { id:"social", label:"Réseaux sociaux", presets:[
      {name:"Post carré",w:1080,h:1080,unit:"px"},{name:"Story / Reel",w:1080,h:1920,unit:"px"},
      {name:"Post paysage",w:1080,h:566,unit:"px"},{name:"Bannière Facebook",w:820,h:312,unit:"px"},
      {name:"Post LinkedIn",w:1200,h:627,unit:"px"},{name:"Couverture X",w:1500,h:500,unit:"px"},
    ]},
    { id:"web", label:"Web & écran", presets:[
      {name:"Présentation 16:9",w:1920,h:1080,unit:"px"},{name:"Présentation 4:3",w:1600,h:1200,unit:"px"},
      {name:"Bannière web",w:1920,h:600,unit:"px"},{name:"Écran HD",w:1280,h:720,unit:"px"},
    ]},
  ];
  let presetCategory = "print";
  let presetOrientation = "portrait";
  const state = { initialized:false, project:{id:null,name:"Design sans titre",pages:[]}, pageIndex:0, canvas:null, zoom:1, history:[], historyIndex:-1, restoring:false, saved:false, activeTab:"templates", grid:false, safe:false, snapLines:[], autoSave:null, lastActivity:Date.now(), filterTimer:null, exporting:false, fonts:null, fontsLoading:false, fontPicker:{open:false,query:"",type:"all"}, icons:null, iconsLoading:false, iconPicker:{query:"",category:"all"}, guides:[], rulersVisible:false, cropping:null, cropStart:null, styleClipboard:null, guideDrag:null, shiftDown:false };
  window.__atelierState = state;
  // Images en cours de placement (anti double-clic sur une miniature).
  const placingImages = new Set();
  // Icônes en cours de placement (anti double-clic) et textes SVG
  // bruts mis en cache (une seule récupération par icône).
  const placingIcons = new Set();
  const iconSvgCache = new Map();
  // Activite utilisateur (clic, touche, saisie) : l'autosave ne se
  // declenche jamais pendant qu'on travaille.
  ["pointerdown","keydown","input"].forEach((eventName) => document.addEventListener(eventName, () => { state.lastActivity = Date.now(); }, { passive: true }));
  const currentPage = () => state.project.pages[state.pageIndex];
  const activeObjects = () => state.canvas?.getActiveObjects() || [];
  // Cadre englobant d'une sélection, en coordonnées de page. Pour
  // une sélection multiple, les left/top des membres sont relatifs
  // au centre du groupe (d'où des X/Y négatifs affichés avant ce
  // correctif) : on prend le cadre du groupe lui-même, qui est en
  // coordonnées absolues.
  function selectionBox(objects) {
    if (!objects.length) return null;
    if (objects.length > 1 && state.canvas) {
      const active = state.canvas.getActiveObject();
      if (active && active.type === "activeSelection") {
        const rect = active.getBoundingRect(true, true);
        return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
      }
    }
    let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
    for (const object of objects) {
      const rect = object.getBoundingRect(true, true);
      left = Math.min(left, rect.left); top = Math.min(top, rect.top);
      right = Math.max(right, rect.left + rect.width); bottom = Math.max(bottom, rect.top + rect.height);
    }
    return { left, top, width: right - left, height: bottom - top };
  }
  const markDirty = () => { state.saved = false; $("#save-status").textContent = "Modifications non enregistrées"; };
  // Sérialisation d'un objet : toObject() lit la source de l'élément
  // (getSrc), pas la propriété src. Pour une image, on force donc la
  // src d'origine (URL R2) quand elle est connue : sans ça, une image
  // réduite sérialiserait sa data URL multi-Mo et l'enregistrement
  // dépasserait la limite de 4,5 Mo du serveur.
  function serializeObject(object) {
    const data = object.toObject(["src","cornerRadius","grayscale","sepia","brightness","contrast","saturation","locked","underline","lineHeight","letterSpacing","textAlign","iconName","iconCategory","iconColor","flipX","flipY","cropL","cropT","cropR","cropB"]);
    if (object.type === "image" && typeof object.src === "string" && object.src && object.src.indexOf("data:") !== 0) data.src = object.src;
    return data;
  }
  // Lecture défensive d'une réponse d'erreur : Vercel renvoie une
  // 413 en texte brut (pas du JSON) quand le corps dépasse 4,5 Mo.
  // On renvoie un message français clair, jamais une SyntaxError.
  async function readErrorDetail(response, fallback, tooHeavy) {
    let text = "";
    try { text = await response.text(); } catch { text = ""; }
    if (response.status === 413) return tooHeavy || "Le design est trop lourd.";
    if (text) {
      try { const data = JSON.parse(text); if (data && typeof data.detail === "string" && data.detail) return data.detail; if (data && typeof data.error === "string" && data.error) return data.error; } catch {}
      if (text.length < 200) return text;
    }
    return fallback;
  }
  function exportErrorMessage(error) {
    const message = error && error.message ? error.message : "";
    if (error instanceof TypeError || /failed to fetch|networkerror|network request failed/i.test(message)) return "L’export a été interrompu (trop long ou connexion coupée). Réessayez.";
    return message || "L’export a échoué.";
  }
  // Historique Ctrl+Z : il couvre tout le projet (toutes les pages
  // + la page active), pas seulement la page affichée. Une page
  // effacée, ajoutée, dupliquée ou déplacée peut donc revenir en
  // arrière, et l'annulation survit au changement de page.
  function projectSnapshot() {
    return JSON.stringify({projectId: state.project.id || null, pages: state.project.pages, pageIndex: state.pageIndex});
  }
  function pushHistory() {
    while (state.history.length > state.historyIndex + 1) state.history.pop();
    state.history.push(projectSnapshot());
    if (state.history.length > 50) state.history.shift();
    state.historyIndex = state.history.length - 1;
  }
  function resetHistory() { state.history = []; state.historyIndex = -1; }
  function snapshot(skipPanels = false) {
    if (state.restoring || !state.canvas) return;
    const page = currentPage();
    page.width = page.width || state.canvas.getWidth() / state.zoom;
    page.height = page.height || state.canvas.getHeight() / state.zoom;
    page.objects = state.canvas.getObjects().filter((object) => !object.isGuide).map((object) => serializeObject(object));
    page.guides = state.guides.map((guide) => ({axis:guide.axis,value:guide.value}));
    pushHistory();
    markDirty();
    // Pendant la saisie, ne pas reconstruire le panneau proprietes ni
    // les calques : cela detruisait le champ en cours d'edition a
    // chaque touche (perte de focus, saccades). Ils se rafraichissent
    // a la prochaine action structurelle (ajout, suppression, fin de
    // deplacement) ou au changement de selection.
    if (!skipPanels) { renderLayers(); updateProperties(); }
  }
  function changePage(delta) {
    const target=state.pageIndex+delta;
    if(target>=0&&target<state.project.pages.length){storeCurrentPage();setPage(state.project.pages[target],target);}
  }
  function movePage(delta) {
    const target=state.pageIndex+delta;if(target<0||target>=state.project.pages.length)return;
    snapshot();storeCurrentPage();const [page]=state.project.pages.splice(state.pageIndex,1);state.project.pages.splice(target,0,page);state.pageIndex=target;pushHistory();setPage(page,target);markDirty();
  }
  function renamePage() {
    const page=currentPage(),chip=document.querySelector(`[data-page-index="${state.pageIndex}"]`);
    if(!chip)return;
    const input=document.createElement("input");
    input.value=page.name||`Page ${state.pageIndex+1}`;input.className="page-rename-input";input.setAttribute("aria-label","Nom de la page");
    chip.replaceWith(input);input.focus();input.select();
    let done=false;
    const commit=()=>{if(done)return;done=true;page.name=input.value.trim()||`Page ${state.pageIndex+1}`;renderPageList();markDirty();};
    input.addEventListener("keydown",(event)=>{if(event.key==="Enter")commit();if(event.key==="Escape"){done=true;renderPageList();}event.stopPropagation();});
    input.addEventListener("blur",commit);
  }
  function deletePage(confirmed=false) {
    if(state.project.pages.length<2){toast("Un projet doit conserver au moins une page.",true);return;}
    const button=$("#delete-page");
    if(!confirmed&&!button.dataset.armed){button.dataset.armed="1";button.classList.add("armed");toast("Cliquez à nouveau pour supprimer cette page.");window.setTimeout(()=>{delete button.dataset.armed;button.classList.remove("armed");},3000);return;}
    delete button.dataset.armed;button.classList.remove("armed");
    // On garde l'état d'avant la suppression dans l'historique :
    // Ctrl+Z ramène la page effacée. On garde aussi l'état d'après,
    // sinon le rétablissement (Ctrl+Maj+Z) n'aurait rien à restaurer.
    snapshot();
    state.project.pages.splice(state.pageIndex,1);const index=Math.max(0,state.pageIndex-1);state.pageIndex=index;pushHistory();setPage(state.project.pages[index],index);markDirty();
  }
  // Repères persistants (cyan, trait plein) + guides d'alignement
  // temporaires (orange, pointillés). Les repères ne s'affichent que
  // quand les règles sont visibles ; les guides d'alignement
  // s'effacent à la fin du déplacement (lines vide).
  function drawGuides(lines = []) {
    if (!state.canvas) return;
    const ctx = state.canvas.contextTop;
    state.canvas.clearContext(ctx);
    const zoom = state.zoom;
    // Le canvas haut est mis à l'échelle retina comme le canvas bas :
    // sans ce facteur, les guides seraient décalés sur écran retina
    // (et avec le sur-échantillonnage).
    const retina = (state.canvas.getRetinaScaling && state.canvas.getRetinaScaling()) || 1;
    ctx.save(); ctx.setTransform(zoom*retina,0,0,zoom*retina,0,0);
    if (state.rulersVisible && state.guides.length) {
      ctx.strokeStyle = "#00B4F0"; ctx.lineWidth = 1 / zoom; ctx.setLineDash([]);
      for (const guide of state.guides) { ctx.beginPath(); if (guide.axis === "x") { ctx.moveTo(guide.value,0); ctx.lineTo(guide.value,currentPage().height); } else { ctx.moveTo(0,guide.value); ctx.lineTo(currentPage().width,guide.value); } ctx.stroke(); }
    }
    if (!lines.length) { ctx.restore(); return; }
    ctx.strokeStyle = "#db7350"; ctx.lineWidth = 1 / zoom; ctx.setLineDash([5 / zoom,4 / zoom]);
    for (const line of lines) { ctx.beginPath(); if (line.axis === "x") { ctx.moveTo(line.value,0); ctx.lineTo(line.value,currentPage().height); } else { ctx.moveTo(0,line.value); ctx.lineTo(currentPage().width,line.value); } ctx.stroke(); }
    ctx.restore();
  }
  function applyImagePreview(object) {
    if(!fabric.Image.filters)return;
    const filters=[];
    if(object.brightness!==undefined&&object.brightness!==1)filters.push(new fabric.Image.filters.Brightness({brightness:object.brightness-1}));
    if(object.contrast!==undefined&&object.contrast!==1)filters.push(new fabric.Image.filters.Contrast({contrast:object.contrast-1}));
    if(object.saturation!==undefined&&object.saturation!==1)filters.push(new fabric.Image.filters.Saturation({saturation:object.saturation-1}));
    if(object.grayscale)filters.push(new fabric.Image.filters.Grayscale());
    if(object.sepia)filters.push(new fabric.Image.filters.Sepia());
    object.filters=filters;object.applyFilters();
  }
  function createCanvas(page) {
    state.restoring = true;
    // Changement de page : le rognage en cours appartient à l'ancienne page.
    state.cropping = null; state.cropStart = null;
    const canvasEl = $("#design-canvas");
    if (state.canvas) state.canvas.dispose();
    state.canvas = new fabric.Canvas(canvasEl, { selection:true, preserveObjectStacking:true, selectionKey:"shiftKey", backgroundColor:page.background || "#ffffff" });
    state.canvas.setDimensions({width:page.width,height:page.height});
    state.canvas.on("object:added", () => { if (!state.restoring) snapshot(); });
    state.canvas.on("object:modified", snapshot);
    state.canvas.on("object:removed", () => { if (!state.restoring) snapshot(); });
    state.canvas.on("selection:created", updateProperties);
    state.canvas.on("selection:updated", updateProperties);
    state.canvas.on("selection:cleared", updateProperties);
    state.canvas.on("selection:cleared", () => { if (state.cropping) exitCropMode(true); });
    state.canvas.on("selection:updated", () => { if (state.cropping && state.canvas.getActiveObject() !== state.cropping) exitCropMode(true); });
    state.canvas.on("object:moving", snapObject);
    state.canvas.on("object:moving", refreshPanelValues);
    state.canvas.on("object:scaling", refreshPanelValues);
    state.canvas.on("mouse:up", () => { state.snapLines = []; drawGuides(); });
    // Les repères persistants sont dessinés sur le calque haut de
    // Fabric, que renderAll efface quand le contexte est sale
    // (changement de sélection, redessin des poignées) : on les
    // redessine après chaque rendu, avec les guides d'alignement
    // en cours s'il y en a.
    state.canvas.on("after:render", () => drawGuides(state.snapLines || []));
    state.canvas.on("text:changed", () => snapshot(true));
    state.canvas.on("object:scaling", () => drawGuides());
    state.canvas.on("object:scaling", scaleTextbox);
    state.canvas.on("object:scaling", cropScaling);
    state.canvas.on("rotating", snapRotation);
    const loadingCanvas = state.canvas;
    state.canvas.loadFromJSON({objects:page.objects || [],background:page.background || "#ffffff"}, () => {
      // Page changée entre-temps : ce chargement est abandonné, on ne
      // touche ni au nouveau canvas, ni au drapeau de restauration
      // (sinon il serait effacé pendant le chargement en cours).
      if (state.canvas !== loadingCanvas) return;
      for (const object of state.canvas.getObjects()) applyLock(object);
    for (const object of state.canvas.getObjects()) if(object.type==="image")applyImagePreview(object);
      for (const object of state.canvas.getObjects()) if(object.type==="image")normalizeCrop(object);
      state.guides = (page.guides || []).map((guide) => ({axis:guide.axis,value:guide.value}));
      state.canvas.renderAll(); state.restoring = false;
      // L'historique ne repart de zéro qu'au premier chargement du
      // projet (resetHistory l'a vidé) : ni le changement de page,
      // ni le premier enregistrement (qui donne son id au projet)
      // ne l'effacent, sinon Ctrl+Z ne pourrait plus rien annuler.
      if (!state.history.length) { state.history = [projectSnapshot()]; state.historyIndex = 0; }
      fitCanvas(); renderPageList(); updateDimensions(); renderLayers(); updateProperties(); drawGuides();
    });
  }
  // Distance du haut d'un element au haut de la coquille de l'editeur,
  // en remontant la chaine offsetParent : offsetTop seul ne suffit pas,
  // les elements n'ont pas tous le meme ancetre positionne (le viewport
  // se mesure depuis .workspace, le panneau depuis la coquille).
  function topInShell(el) {
    const shell = document.querySelector(".editor-shell");
    let top = 0;
    let node = el;
    while (node && node !== shell) {
      top += node.offsetTop;
      node = node.offsetParent;
      if (!node) break;
    }
    return top;
  }
  // Hauteur du viewport cachee par les feuilles ouvertes (mobile).
  // Mesuree sur les positions de mise en page (offsetTop ignore les
  // transformations) : pendant la glissade d'ouverture, le rectangle
  // visuel est encore en mouvement et donnerait un recouvrement faux.
  function sheetsOverlapHeight(viewport) {
    const vTop = topInShell(viewport), vBottom = vTop + viewport.offsetHeight;
    let overlap = 0;
    const panel = $("#left-panel");
    if (panel && !panel.classList.contains("closed")) {
      const pTop = topInShell(panel), pBottom = pTop + panel.offsetHeight;
      overlap += Math.max(0, Math.min(pBottom, vBottom) - Math.max(pTop, vTop));
    }
    const props = document.querySelector(".properties-panel");
    if (props && props.classList.contains("sheet-open")) {
      const pTop = topInShell(props), pBottom = pTop + props.offsetHeight;
      overlap += Math.max(0, Math.min(pBottom, vBottom) - Math.max(pTop, vTop));
    }
    return overlap;
  }
  function fitCanvas() {
    if (!state.canvas) return;
    const viewport = $("#canvas-viewport");
    const page = currentPage();
    // Mobile/tablette : la partie du viewport cachee par un panneau ouvert
    // (feuille du bas sur mobile, panneau lateral flottant sur tablette)
    // ne compte pas dans la zone visible. Une feuille depasse sous le
    // viewport (elle couvre aussi la barre de pages) : seule la partie
    // qui recouvre le viewport compte.
    let availW = viewport.clientWidth, availH = viewport.clientHeight;
    let hiddenBottom = 0, hiddenLeft = 0;
    const mobile = window.innerWidth <= 600;
    const panel = $("#left-panel");
    if (panel && !panel.classList.contains("closed") && getComputedStyle(panel).position === "absolute") {
      if (mobile) hiddenBottom = sheetsOverlapHeight(viewport);
      else hiddenLeft = panel.offsetWidth;
    }
    const props = document.querySelector(".properties-panel");
    if (props && props.classList.contains("sheet-open")) hiddenBottom = sheetsOverlapHeight(viewport);
    availW -= hiddenLeft;
    availH -= hiddenBottom;
    // La zone visible est en haut du viewport (mobile) ou a droite du
    // panneau (tablette) : le canvas doit s'y centrer, pas au centre du
    // viewport entier (sinon il passe sous le panneau). On decale le
    // viewport par rembourrage pour que le centrage flex tombe dans la
    // zone visible.
    if (mobile) viewport.style.paddingBottom = hiddenBottom ? `${hiddenBottom + 12}px` : "";
    else viewport.style.paddingLeft = hiddenLeft ? `${hiddenLeft + 38}px` : "";
    const pad = mobile ? 24 : 80;
    const ratio = Math.min((availW - pad) / page.width, (availH - pad) / page.height, 1);
    // Avec une feuille ouverte, la bande visible est petite : le zoom
    // minimum descend a 5 % pour qu'une page haute y tienne entiere.
    setZoom(Math.max(mobile && hiddenBottom ? .05 : .12, ratio));
  }
  function setZoom(value) {
    state.zoom = Math.max(.12, Math.min(2.5, value));
    const page = currentPage(); if (!state.canvas || !page) return;
    const w = Math.round(page.width * state.zoom), h = Math.round(page.height * state.zoom);
    // Sur-échantillonnage (façon Canva) : le backing store garde la
    // pleine résolution de la page (× devicePixelRatio, plus grand côté
    // ≤ 4096 px) pendant que le zoom ne s'applique qu'à la taille CSS
    // et à la transformation Fabric. Fabric lit fabric.devicePixelRatio
    // à chaque setDimensions (scaling retina), on l'ajuste donc ici.
    const dpr = window.devicePixelRatio || 1;
    fabric.devicePixelRatio = dpr * renderScale();
    state.canvas.setDimensions({width:w,height:h});
    state.canvas.setZoom(state.zoom);
    const container = state.canvas.wrapperEl;
    container.style.width = `${w}px`; container.style.height = `${h}px`;
    $("#canvas-wrap").style.width = `${w}px`; $("#canvas-wrap").style.height = `${h}px`;
    $("#zoom-label").textContent = `${Math.round(state.zoom * 100)}%`;
    const zoomSlider = $("#zoom-slider");
    if (zoomSlider) zoomSlider.value = String(Math.round(state.zoom * 100));
    const zoomLabelBottom = $("#zoom-label-bottom");
    if (zoomLabelBottom) zoomLabelBottom.textContent = `${Math.round(state.zoom * 100)}%`;
    state.canvas.calcOffset(); state.canvas.renderAll();
    drawRulers();
  }
  // Facteur de sur-échantillonnage du rendu : 1 quand le zoom est à
  // 100 % ou plus (le backing store est déjà en pleine résolution),
  // plus grand à petit zoom pour que le texte et les images restent
  // nets une fois réduits à l'affichage.
  function renderScale() {
    const page = currentPage(); if (!page || !state.zoom) return 1;
    const dpr = window.devicePixelRatio || 1;
    const maxSide = Math.max(page.width, page.height);
    const target = Math.min(maxSide * dpr, 4096);
    const current = maxSide * state.zoom * dpr;
    return Math.max(1, target / Math.max(1, current));
  }
  function updateDimensions() {
    const page = currentPage(); if (!page) return;
    $("#dimensions").textContent = `${page.width} × ${page.height} px`;
  }
  function setPage(page, index = 0) {
    if (!page.objects) page.objects = [];
    if (!page.width) page.width = 1080;
    if (!page.height) page.height = 1080;
    state.project.pages[index] = page; state.pageIndex = index; createCanvas(page);
  }
  function addObject(object) {
    const page = currentPage();
    const left = object._positionExplicit ? object.left : Math.round((page.width - object.getScaledWidth()) / 2);
    const top = object._positionExplicit ? object.top : Math.round((page.height - object.getScaledHeight()) / 2);
    object.set({originX:"left",originY:"top",left,top,cornerColor:"#c9a86a",borderColor:"#c9a86a",transparentCorners:false});
    state.canvas.add(object); state.canvas.setActiveObject(object); object.setCoords(); state.canvas.requestRenderAll(); updateProperties();
  }
  function addText(text, size = 40, weight = false) {
    const object = new fabric.Textbox(text, {width:500,fontSize:size,fontFamily:"Manrope",fontWeight:weight?"bold":"normal",fill:"#293f39",lineHeight:1.2,originX:"left",originY:"top"});
    addObject(object); object.enterEditing(); object.selectAll();
  }
  function addShape(type) {
    const common = {fill:"#c86643",strokeWidth:0,originX:"left",originY:"top"};
    let shape;
    if (type === "circle") shape = new fabric.Ellipse({...common,rx:72,ry:72,width:144,height:144});
    else if (type === "triangle") shape = new fabric.Triangle({...common,width:150,height:145});
    else if (type === "line") shape = new fabric.Line([0,0,190,0],{...common,stroke:"#293f39",strokeWidth:5,fill:""});
    else if (type === "star") shape = new fabric.Polygon(Array.from({length:10},(_,i)=>{const a=-Math.PI/2+i*Math.PI/5,r=i%2?40:90;return{x:95+r*Math.cos(a),y:95+r*Math.sin(a)}}),{...common,width:190,height:190});
    else if (type === "arrow") shape = new fabric.Polygon([{x:0,y:35},{x:130,y:35},{x:130,y:0},{x:190,y:55},{x:130,y:110},{x:130,y:75},{x:0,y:75}],{...common,width:190,height:110});
    else shape = new fabric.Rect({...common,width:180,height:125,rx:type==="roundRect"?20:0,ry:type==="roundRect"?20:0});
    addObject(shape);
  }
  function escapeText(text){return escapeHTML(text).replace(/\n/g," ");}
  function setPanel(tab) {
    state.activeTab = tab;
    const content=$("#panel-content");content.classList.remove("panel-swap");void content.offsetWidth;content.classList.add("panel-swap");
    const labels = {designs:["MES DESIGNS","Mes designs"],templates:["COMMENCER","Modèles"],elements:["COMPOSER","Éléments"],text:["ÉCRIRE","Texte"],photos:["INSPIRATION","Photos"],uploads:["VOTRE BIBLIOTHÈQUE","Importer"],artworks:["VOS ŒUVRES","Mes œuvres"],background:["PERSONNALISER","Fond"]};
    const label=labels[tab]||labels.templates;
    $("#panel-kicker").textContent=label[0];$("#panel-title").textContent=label[1];
    $$(".tool-tab[data-tab]").forEach((button)=>button.classList.toggle("active",button.dataset.tab===tab));
    try { renderPanel(); } catch(error) { toast("Le panneau n’a pas pu s’ouvrir.", true); }
  }
  function renderPanel() {
    const root=$("#panel-content");
    // Une erreur dans un onglet ne doit jamais vider tout le panneau :
    // on affiche l'erreur dans le panneau, avec un bouton réessayer.
    try {
    if (state.activeTab==="designs") {
      root.innerHTML=`<div class="action-card"><h3>Vos designs enregistrés</h3><p>Ouvrez un design pour le modifier, dupliquez-le ou supprimez-le.</p></div><div id="designs-list" class="design-list"></div>`;
      loadDesigns();
    } else if (state.activeTab==="templates") {
      root.innerHTML=`<input class="panel-search" id="template-search" placeholder="Rechercher un modèle…"><div class="action-card"><h3>Créer votre format</h3><div class="field"><label>Unité</label><select id="custom-unit"><option value="px">Pixels</option><option value="mm">Millimètres</option><option value="cm">Centimètres</option></select></div><div class="field-row"><div class="field"><label>Largeur</label><input id="custom-width" type="number" value="${currentPage()?.width||1080}" min="1" max="6000"></div><div class="field"><label>Hauteur</label><input id="custom-height" type="number" value="${currentPage()?.height||1080}" min="1" max="6000"></div></div><button id="create-custom">Créer une page vierge</button><button id="open-size-presets" class="panel-action">Tailles prédéfinies · A4, A3, B5…</button></div><div class="panel-template-list" id="panel-template-list" style="display:contents"></div>`;
      root.querySelector("#create-custom").onclick=()=>{const unit=$("#custom-unit").value,factor={px:1,mm:96/25.4,cm:96/2.54}[unit],rawWidth=Number($("#custom-width").value),rawHeight=Number($("#custom-height").value),width=Math.round(rawWidth*factor),height=Math.round(rawHeight*factor);if(!width||!height||width>6000||height>6000){toast("Dimensions valides requises (1 à 6000 px après conversion).",true);return;}const physicalWidthMm=unit==="px"?rawWidth*25.4/96:unit==="cm"?rawWidth*10:rawWidth,physicalHeightMm=unit==="px"?rawHeight*25.4/96:unit==="cm"?rawHeight*10:rawHeight;state.project={id:null,name:$("#project-name").value,pages:[{width,height,physicalWidthMm,physicalHeightMm,background:"#ffffff",objects:[]}]};resetHistory();setPage(state.project.pages[0]);};
      root.querySelector("#open-size-presets").onclick=openSizePresets;
      loadTemplatesIntoPanel(); root.querySelector("#template-search").addEventListener("input",filterTemplates);
    } else if(state.activeTab==="elements") {
      root.innerHTML=`<div class="element-button" data-shape="rect"><span>▭</span>Rectangle</div><div class="element-button" data-shape="roundRect"><span>▢</span>Arrondi</div><div class="element-button" data-shape="circle"><span>◯</span>Cercle</div><div class="element-button" data-shape="triangle"><span>△</span>Triangle</div><div class="element-button" data-shape="line"><span>―</span>Ligne</div><div class="element-button" data-shape="arrow"><span>➜</span>Flèche</div><div class="element-button" data-shape="star"><span>☆</span>Étoile</div><div class="action-card"><h3>Icônes</h3><p>Choisissez une icône Boxicons : elle s’ajoute au centre de la page. Sa couleur se change ensuite dans le panneau de droite.</p></div><input class="panel-search" id="icon-search" placeholder="Rechercher une icône…" aria-label="Rechercher une icône"><div id="icon-types" class="icon-types"></div><div id="icon-grid" class="icon-grid"></div><div id="icon-count" class="icon-count"></div><div class="action-card"><h3>Calques</h3><p>Sélectionnez un élément pour le personnaliser. Glissez dans la liste des calques pour changer l’ordre.</p></div>`;
      $$("[data-shape]",root).forEach(button=>button.onclick=()=>addShape(button.dataset.shape));
      initIconPicker();
    } else if(state.activeTab==="text") {
      root.innerHTML=`<button class="panel-action" id="add-heading" style="font-size:20px;font-weight:700">Ajouter un titre</button><button class="panel-action" id="add-subheading" style="font-size:16px">Ajouter un sous-titre</button><button class="panel-action" id="add-body">Ajouter un paragraphe</button><div class="action-card"><h3>Modifier le texte</h3><p>Double-cliquez sur un texte du canvas pour saisir votre contenu directement.</p></div>`;
      $("#add-heading").onclick=()=>addText("Votre titre",56,true);$("#add-subheading").onclick=()=>addText("Un sous-titre",36);$("#add-body").onclick=()=>addText("Ajoutez votre texte ici",23);
    } else if(state.activeTab==="artworks") {
      const artworks=(window.EDITOR_CONFIG&&window.EDITOR_CONFIG.artworks)||[];
      root.innerHTML=artworks.length?`<div class="action-card"><h3>Vos œuvres</h3><p>Cliquez sur une œuvre pour l’ajouter à la page.</p></div><div class="upload-gallery" id="artworks-gallery" style="display:contents"></div>`:`<div class="action-card"><h3>Vos œuvres</h3><p>Vous n’avez pas encore d’œuvre. Ouvrez une exposition dans l’éditeur et ajoutez votre première œuvre, elle apparaîtra ici.</p></div>`;
      const gallery=$("#artworks-gallery");
      if(gallery){gallery.innerHTML=artworks.map((item)=>`<img class="asset-thumb" src="${escapeHTML(item.imageUrl)}" data-src="${escapeHTML(item.imageUrl)}" alt="${escapeHTML(item.title)}" title="${escapeHTML(item.title)}">`).join("");$$(".asset-thumb",gallery).forEach((image)=>image.onclick=()=>addImage(image.dataset.src));}
    } else if(state.activeTab==="uploads") {
      root.innerHTML=`<label class="upload-drop" id="upload-drop"><strong>↑ Importer une image</strong>Déposez un fichier ici ou cliquez pour parcourir<br>JPG · PNG · WebP · SVG · sans limite de taille</label><div class="upload-gallery" id="upload-gallery" style="display:contents"></div>`;
      $("#upload-drop").onclick=()=>$("#file-input").click();$("#upload-drop").ondragover=(event)=>{event.preventDefault();event.currentTarget.style.background="#f0f3ed";};$("#upload-drop").ondragleave=(event)=>{event.currentTarget.style.background="";};$("#upload-drop").ondrop=(event)=>{event.preventDefault();uploadFiles(event.dataTransfer.files);};
      loadUploads();
    } else if(state.activeTab==="photos") {
      root.innerHTML=`<div class="action-card"><h3>Formes & compositions</h3><p>Quelques images abstraites libres intégrées pour démarrer. Les compositions sont générées localement.</p><button id="load-abstracts">Ajouter une composition graphique</button><button class="panel-action" id="open-upload">Importer mes photos</button></div><div class="background-colors" id="photo-swatches"></div>`;
      root.querySelector("#load-abstracts").onclick=()=>addAbstractPhoto();root.querySelector("#open-upload").onclick=()=>{setPanel("uploads");setTimeout(()=>$("#file-input").click(),0);};
      $("#photo-swatches").innerHTML=`<button style="background:#d9e3d8" data-abstract="#d9e3d8"></button><button style="background:#f1d0b1" data-abstract="#f1d0b1"></button><button style="background:#d4e4eb" data-abstract="#d4e4eb"></button><button style="background:#e8d8e6" data-abstract="#e8d8e6"></button><button style="background:#f0e2cd" data-abstract="#f0e2cd"></button>`;
      $$("[data-abstract]").forEach(button=>button.onclick=()=>addAbstractPhoto(button.dataset.abstract));
    } else {
      root.innerHTML=`<div class="action-card"><h3>Couleur de la page</h3><p>Choisissez une couleur pour l’arrière-plan de votre design.</p><div class="field"><label>Couleur personnalisée</label><input type="color" id="page-color" value="${escapeHTML(currentPage().background||"#ffffff")}"></div></div><div class="background-colors">${palette.map(color=>`<button data-bg="${color}" style="background:${color}" title="${color}"></button>`).join("")}</div><div class="action-card"><h3>Pages</h3><div class="page-size-presets"><button data-size="1080,1080">Carré · 1080</button><button data-size="1080,1920">Story · 1080</button><button data-size="794,1123">A4 · 794</button><button data-size="1600,900">Présentation</button></div></div>`;
      $("#page-color").oninput=(event)=>setBackground(event.target.value);$$("[data-bg]",root).forEach(button=>button.onclick=()=>setBackground(button.dataset.bg));$$("[data-size]",root).forEach(button=>button.onclick=()=>resizePage(...button.dataset.size.split(",").map(Number)));
    }
    } catch(error) {
      if (root) root.innerHTML=`<div class="action-card"><h3>Le panneau n’a pas pu s’ouvrir</h3><p>${escapeHTML(error.message||"Erreur inconnue.")}</p><button class="panel-action" id="panel-retry">Réessayer</button></div>`;
      const retry=$("#panel-retry");if(retry)retry.onclick=()=>setPanel(state.activeTab);
    }
  }
  async function loadDesigns() {
    const list=$("#designs-list");if(!list)return;
    list.innerHTML=`<div class="action-card"><p>Chargement…</p></div>`;
    try {
      const response=await fetch("/api/atelier/projects");if(!response.ok)throw new Error("Impossible de charger vos designs.");
      const designs=await response.json();
      if(!designs.length){list.innerHTML=`<div class="action-card"><h3>Aucun design enregistré</h3><p>Ouvrez un modèle, puis Enregistrer.</p></div>`;return;}
      list.innerHTML=designs.map((d)=>`<div class="design-row"><button class="design-open" data-open="${escapeHTML(d.id)}" title="Ouvrir ${escapeHTML(d.name)}">${d.thumbnail?`<img class="design-thumb" src="${escapeHTML(d.thumbnail)}" alt="">`:""}<span class="design-meta"><strong>${escapeHTML(d.name)}</strong>${d.updatedAt?`<small>${new Date(d.updatedAt).toLocaleDateString("fr-FR")}</small>`:""}</span></button><button class="design-action" data-duplicate="${escapeHTML(d.id)}" title="Dupliquer">⧉</button><button class="design-action design-danger" data-delete="${escapeHTML(d.id)}" title="Supprimer">×</button></div>`).join("");
      $$("[data-open]",list).forEach(button=>button.onclick=()=>openDesign(button.dataset.open));
      $$("[data-duplicate]",list).forEach(button=>button.onclick=()=>duplicateDesign(button.dataset.duplicate));
      $$("[data-delete]",list).forEach(button=>button.onclick=()=>deleteDesign(button));
    } catch(error){list.innerHTML=`<div class="action-card"><p>${escapeHTML(error.message)}</p></div>`;}
  }
  async function openDesign(id) {
    await loadProject(id);
    if(state.project.id===id){history.replaceState(null,"",`/tools/portfolio-pdf?project=${encodeURIComponent(id)}`);toast("Design ouvert.");}
  }
  async function duplicateDesign(id) {
    try {const response=await fetch(`/api/atelier/projects/${encodeURIComponent(id)}`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"duplicate"})});if(!response.ok)throw new Error(await readErrorDetail(response,"Impossible de dupliquer ce design."));toast("Copie créée.");loadDesigns();}
    catch(error){toast(error.message,true);}
  }
  async function deleteDesign(button) {
    const id=button.dataset.delete;
    if(!button.dataset.armed){button.dataset.armed="1";button.textContent="Confirmer ?";button.classList.add("armed");window.setTimeout(()=>{delete button.dataset.armed;button.textContent="×";button.classList.remove("armed");},3000);return;}
    try {const response=await fetch(`/api/atelier/projects/${encodeURIComponent(id)}`,{method:"DELETE"});if(!response.ok)throw new Error(await readErrorDetail(response,"Impossible de supprimer ce design."));toast("Design supprimé.");
      if(state.project.id===id){state.project={id:null,name:"Design sans titre",pages:[{width:1080,height:1080,background:"#ffffff",objects:[]}]};resetHistory();$("#project-name").value=state.project.name;state.saved=false;$("#save-status").textContent="Modifications non enregistrées";history.replaceState(null,"","/tools/portfolio-pdf");setPage(state.project.pages[0],0);}
      loadDesigns();}
    catch(error){toast(error.message,true);}
  }
  async function loadTemplatesIntoPanel() {
    const list=$("#panel-template-list");if(!list)return;
    try {
      const response=await fetch("/api/atelier/templates");if(!response.ok)throw new Error("Galerie indisponible.");
      const templates=await response.json();
      list.innerHTML=templates.map((item,index)=>`<button class="panel-template" data-template="${escapeHTML(item.id)}" data-name="${escapeHTML(item.name)}"><span class="panel-sample" style="--sample-bg:${samples[index%samples.length][0]};--sample-main:${samples[index%samples.length][1]};--sample-text:${samples[index%samples.length][2]}"><span>${escapeHTML((item.objects?.find(object=>object.text)?.text||item.name).split("\n").slice(0,2).join("\n"))}</span></span><small>${escapeHTML(item.name)}</small></button>`).join("");
      $$("[data-template]",list).forEach(button=>button.onclick=()=>openTemplate(button.dataset.template));
    } catch(error){list.innerHTML=`<div class="action-card">${escapeHTML(error.message)}</div>`;}
  }
  function filterTemplates(event){const query=event.target.value.toLocaleLowerCase("fr");$$(".panel-template").forEach(button=>button.hidden=!button.dataset.name.toLocaleLowerCase("fr").includes(query));}
  function presetDims(preset){return presetOrientation==="landscape"?{w:preset.h,h:preset.w}:{w:preset.w,h:preset.h};}
  function renderSizePresetGrid() {
    const grid=$("#size-preset-grid");if(!grid)return;
    const category=SIZE_PRESETS.find(item=>item.id===presetCategory)||SIZE_PRESETS[0];
    grid.innerHTML=category.presets.map((preset)=>{
      const dims=presetDims(preset);
      const scale=Math.min(1,36/dims.w,44/dims.h);
      const tw=Math.max(6,Math.round(dims.w*scale)),th=Math.max(6,Math.round(dims.h*scale));
      return `<button class="size-preset-item" data-preset="${escapeHTML(preset.name)}" title="${escapeHTML(preset.name)} · ${dims.w} × ${dims.h} ${preset.unit}"><span class="size-preset-thumb" style="width:${tw}px;height:${th}px"></span><strong>${escapeHTML(preset.name)}</strong><small>${dims.w} × ${dims.h} ${preset.unit}</small></button>`;
    }).join("");
    $$(".size-preset-item",grid).forEach(button=>button.onclick=()=>applySizePreset(button.dataset.preset));
    $$(".size-preset-tab").forEach(button=>button.classList.toggle("active",button.dataset.category===presetCategory));
    $$("[data-orient]").forEach(button=>button.classList.toggle("active",button.dataset.orient===presetOrientation));
  }
  function applySizePreset(name) {
    const preset=SIZE_PRESETS.flatMap(item=>item.presets).find(item=>item.name===name);
    const widthInput=$("#custom-width"),heightInput=$("#custom-height"),unitSelect=$("#custom-unit");
    if(!preset||!widthInput||!heightInput||!unitSelect){closeSizePresets();return;}
    const dims=presetDims(preset);
    unitSelect.value=preset.unit;widthInput.value=dims.w;heightInput.value=dims.h;
    closeSizePresets();
    toast(`Format ${preset.name} appliqué (${dims.w} × ${dims.h} ${preset.unit}).`);
  }
  function openSizePresets() {
    closeSizePresets();
    const scope=document.querySelector(".atelier-scope")||document.body;
    const overlay=document.createElement("div");
    overlay.className="size-preset-overlay";overlay.id="size-preset-overlay";
    overlay.innerHTML=`<div class="size-preset-dialog" role="dialog" aria-modal="true" aria-label="Tailles prédéfinies"><div class="size-preset-head"><div><p class="eyebrow">NOUVEAU FORMAT</p><h3>Tailles prédéfinies</h3></div><button class="icon-button" id="size-preset-close" title="Fermer" aria-label="Fermer">×</button></div><div class="size-preset-tabs">${SIZE_PRESETS.map(item=>`<button class="size-preset-tab" data-category="${item.id}">${escapeHTML(item.label)}</button>`).join("")}</div><div class="size-preset-orient"><span>Orientation</span><button data-orient="portrait">Portrait</button><button data-orient="landscape">Paysage</button></div><div class="size-preset-grid" id="size-preset-grid"></div><p class="size-preset-note">Cliquez sur un format pour l’appliquer au formulaire « Créer votre format », puis « Créer une page vierge ».</p></div>`;
    scope.appendChild(overlay);
    $$(".size-preset-tab",overlay).forEach(button=>button.onclick=()=>{presetCategory=button.dataset.category;renderSizePresetGrid();});
    $$("[data-orient]",overlay).forEach(button=>button.onclick=()=>{presetOrientation=button.dataset.orient;renderSizePresetGrid();});
    $("#size-preset-close",overlay).onclick=closeSizePresets;
    overlay.addEventListener("mousedown",(event)=>{if(event.target===overlay)closeSizePresets();});
    document.addEventListener("keydown",closeSizePresetsOnEscape);
    renderSizePresetGrid();
  }
  function closeSizePresetsOnEscape(event){if(event.key==="Escape")closeSizePresets();}
  function closeSizePresets() {
    document.removeEventListener("keydown",closeSizePresetsOnEscape);
    const overlay=$("#size-preset-overlay");if(overlay)overlay.remove();
  }
  async function openTemplate(id) {
    try {const response=await fetch(`/api/atelier/templates/${encodeURIComponent(id)}`);if(!response.ok)throw new Error((await response.json()).detail||"Modèle introuvable.");const template=await response.json();const page=template.pages?.[0]||template;state.project={id:null,name:template.name,pages:JSON.parse(JSON.stringify(template.pages||[page]))};resetHistory();$("#project-name").value=state.project.name;setPage(state.project.pages[0],0);
    // L'adresse reflète le modèle chargé (constaté en vérification
    // live : elle gardait le ?template= du premier modèle).
    const url = new URL(window.location.href);
    url.searchParams.set("template", id);
    window.history.replaceState(null, "", url.toString());
    toast("Modèle ouvert. Personnalisez-le à votre façon.");}
    catch(error){toast(error.message,true);}
  }
  function addAbstractPhoto(color="#d9e3d8") {
    const svg=`<svg xmlns="http://www.w3.org/2000/svg" width="900" height="700"><rect width="900" height="700" fill="${color}"/><circle cx="640" cy="210" r="205" fill="#c86643"/><path d="M0 520 Q300 330 570 530 T900 510 V700 H0Z" fill="#365447"/><path d="M70 600 Q280 440 500 600" fill="none" stroke="#f4d791" stroke-width="23" stroke-linecap="round"/></svg>`;
    const src=`data:image/svg+xml;base64,${btoa(unescape(encodeURIComponent(svg)))}`;
    fabric.Image.fromURL(src,image=>{image.set({width:360,height:280,scaleX:1,scaleY:1,src});addObject(image);},{crossOrigin:"anonymous"});
  }
  async function loadUploads() {
    try {const response=await fetch("/api/atelier/uploads");if(!response.ok)throw new Error();const uploads=await response.json();const root=$("#upload-gallery");if(!root)return;root.innerHTML=uploads.map(file=>`<img class="asset-thumb" src="${escapeHTML(file.thumbnail)}" data-src="${escapeHTML(file.url)}" alt="Image importée" title="Cliquer pour ajouter">`).join("");$$(".asset-thumb",root).forEach(image=>image.onclick=()=>addImage(image.dataset.src));}
    catch(_){const root=$("#upload-gallery");if(root)root.innerHTML=`<div class="action-card"><p>Impossible de charger les images importées.</p><button class="panel-action" id="uploads-retry">Réessayer</button></div>`;const retry=$("#uploads-retry");if(retry)retry.onclick=()=>loadUploads();toast("Impossible de charger les images importées.",true);}
  }
  // Import d'un fichier : les images raster (JPG, PNG, WebP) partent
  // en direct vers R2 par URL presignee, sans limite de taille (les
  // octets ne passent jamais par Vercel) ; les SVG passent par le
  // proxy serveur, qui controle leur securite avant stockage. Si
  // l'envoi direct echoue, les petits fichiers (4,5 Mo max) repassent
  // par le proxy ; au-dela, l'erreur est affichee telle quelle.
  const PROXY_SIZE_LIMIT = 4500000;
  const RASTER_TYPES = ["image/jpeg", "image/jpg", "image/png", "image/webp"];
  async function uploadFileProxy(file) {
    const body = new FormData(); body.append("file", file);
    const response = await fetch("/api/atelier/uploads", { method: "POST", body });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.detail || "Import refusé.");
    return result.url;
  }
  async function uploadFileDirect(file) {
    const presign = await fetch("/api/atelier/uploads/presign", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ filename: file.name, contentType: file.type, size: file.size }) });
    const result = await presign.json().catch(() => ({}));
    if (!presign.ok) throw new Error(result.detail || result.error || "Import impossible.");
    await new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open("PUT", result.uploadUrl);
      xhr.setRequestHeader("Content-Type", result.contentType);
      xhr.upload.onprogress = (event) => { if (event.lengthComputable) toast(`Import en cours… ${Math.round((event.loaded / event.total) * 100)} %`); };
      xhr.onload = () => { if (xhr.status >= 200 && xhr.status < 300) resolve(); else reject(new Error("L’envoi direct vers le stockage a échoué.")); };
      xhr.onerror = () => reject(new Error("L’envoi direct vers le stockage a échoué."));
      xhr.timeout = 0;
      xhr.send(file);
    });
    return result.url;
  }
  async function uploadFile(file) {
    const isSvg = file.type === "image/svg+xml" || /\.svg$/i.test(file.name);
    if (isSvg) return uploadFileProxy(file);
    if (!RASTER_TYPES.includes(file.type)) return uploadFileProxy(file);
    try {
      toast("Import en cours…");
      return await uploadFileDirect(file);
    } catch (error) {
      if (file.size <= PROXY_SIZE_LIMIT) return uploadFileProxy(file);
      throw error;
    }
  }
  // Bibliothèque partagée : chaque image importée rejoint « Mes œuvres »
  // (POST /api/library, une ligne par URL, pas de doublon côté serveur),
  // pour la retrouver et la réutiliser sans réimporter. L'URL stockée
  // est la diffusion /api/r2/... : l'URL /api/atelier/file/... est
  // réservée au propriétaire et ne chargerait pas pour les visiteurs
  // d'une expo publique. Les SVG restent hors bibliothèque (les images
  // d'œuvres de la plateforme sont raster). Un échec ici ne bloque
  // jamais l'import : la bibliothèque est un bonus.
  async function addToLibrary(file, url) {
    try {
      if (!url || typeof url !== "string") return;
      if (/\.svg(\?|#|$)/i.test(url)) return;
      const servingUrl = url.replace("/api/atelier/file/", "/api/r2/");
      if (servingUrl === url) return;
      const title = (file && file.name ? file.name.replace(/\.[^.]+$/, "") : "") || "Image Atelier";
      await fetch("/api/library", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ title, imageUrl: servingUrl }) });
    } catch { /* bibliothèque indisponible : l'import reste réussi */ }
  }
  async function uploadFiles(files) {
    for(const file of files){try{const url=await uploadFile(file);addToLibrary(file,url);toast("Image importée.");await loadUploads();addImage(url);}catch(error){toast(error.message,true);}}
  }
  // Charge une image pour le canvas : les images raster sont reduites
  // a 3000 px max cote avant placement (memoire et rendus plus
  // legers), les SVG et les data URL passent tels quels. L'appelant
  // garde l'URL d'origine comme src de l'objet : sauvegardes et
  // export PDF restent en pleine qualite.
  const MAX_IMAGE_SIDE = 3000;
  function loadCanvasImage(url, done) {
    // toObject() sérialise getSrc() (la source de l'élément), pas la
    // propriété src : pour une image réduite, on force getSrc à
    // retourner l'URL d'origine, sinon le projet sauvegardé contiendrait
    // la data URL multi-Mo et l'enregistrement échouerait en 413.
    const finish = (image) => { if (image && typeof url === "string" && url) image.getSrc = () => url; done(image); };
    const isSvg = /\.svg(\?|#|$)/i.test(url) || url.indexOf("data:image/svg") === 0;
    if (isSvg || url.indexOf("data:") === 0) {
      fabric.Image.fromURL(url, finish, { crossOrigin: "anonymous" });
      return;
    }
    const loader = new Image();
    loader.crossOrigin = "anonymous";
    loader.onload = () => {
      let source = url;
      const maxSide = Math.max(loader.naturalWidth, loader.naturalHeight);
      if (maxSide > MAX_IMAGE_SIDE) {
        const ratio = MAX_IMAGE_SIDE / maxSide;
        const off = document.createElement("canvas");
        off.width = Math.max(1, Math.round(loader.naturalWidth * ratio));
        off.height = Math.max(1, Math.round(loader.naturalHeight * ratio));
        off.getContext("2d").drawImage(loader, 0, 0, off.width, off.height);
        source = off.toDataURL(/\.png(\?|#|$)/i.test(url) ? "image/png" : "image/jpeg", 0.92);
      }
      fabric.Image.fromURL(source, finish, { crossOrigin: "anonymous" });
    };
    loader.onerror = () => { fabric.Image.fromURL(url, finish, { crossOrigin: "anonymous" }); };
    loader.src = url;
  }
  function addImage(url) {
    // Retour immédiat + garde-fou : un second clic pendant le
    // chargement est ignoré (sinon l'image se retrouve en double).
    if (placingImages.has(url)) return;
    placingImages.add(url);
    window.setTimeout(() => placingImages.delete(url), 10000);
    toast("Ajout de l’image…");
    loadCanvasImage(url, (image) => {
      placingImages.delete(url);
      if(!image.width){toast("Cette image ne peut pas être ouverte.",true);return;}
      const max=Math.min(currentPage().width*.52/image.width,currentPage().height*.52/image.height,1);
      image.set({scaleX:max,scaleY:max,src:url,cornerRadius:0,brightness:1,contrast:1,saturation:1});
      addObject(image);
    });
  }
  // Icônes Boxicons (1634, licence MIT) : le catalogue vient de
  // /api/atelier/icons, les SVG sont servis depuis
  // public/atelier/icons/<catégorie>/<id>.svg. Une icône est placée
  // comme une image PNG haute résolution (1024 px) : l'export PDF/JPG
  // la rend comme n'importe quelle image, sans rien changer côté
  // serveur. Sa couleur se change ensuite dans le panneau de droite
  // (le SVG est recoloré puis re-rastérisé).
  const ICON_SIZE = 120, ICON_PNG_SIZE = 1024, ICON_GRID_LIMIT = 120;
  const ICON_DEFAULT_COLOR = "#111110";
  function iconById(id){const list=state.icons||[];return list.find(icon=>icon.id===id)||null;}
  function iconSvgUrl(icon){return `/atelier/icons/${icon.category}/${icon.id}.svg`;}
  async function iconSvgText(icon){
    if(iconSvgCache.has(icon.id))return iconSvgCache.get(icon.id);
    const response=await fetch(iconSvgUrl(icon));
    if(!response.ok)throw new Error("Icône indisponible.");
    const text=await response.text();
    iconSvgCache.set(icon.id,text);
    return text;
  }
  async function iconPngDataUrl(icon,color){
    const raw=await iconSvgText(icon);
    // Les SVG Boxicons n'ont aucun attribut fill : la couleur posée
    // sur la racine est héritée par tous les chemins et cercles.
    const colored=raw.replace(/<svg\s/i,`<svg fill="${color}" `);
    const dataUrl=`data:image/svg+xml;base64,${btoa(unescape(encodeURIComponent(colored)))}`;
    const image=await new Promise((resolve,reject)=>{const loader=new Image();loader.onload=()=>resolve(loader);loader.onerror=()=>reject(new Error("Icône illisible."));loader.src=dataUrl;});
    const off=document.createElement("canvas");off.width=ICON_PNG_SIZE;off.height=ICON_PNG_SIZE;
    off.getContext("2d").drawImage(image,0,0,ICON_PNG_SIZE,ICON_PNG_SIZE);
    return off.toDataURL("image/png");
  }
  async function loadIconCatalog(){
    if(state.icons||state.iconsLoading)return state.icons;
    state.iconsLoading=true;
    try{
      const response=await fetch("/api/atelier/icons");
      if(!response.ok)throw new Error("Catalogue indisponible.");
      const data=await response.json();
      if(Array.isArray(data.icons)&&data.icons.length){state.icons=data.icons;state.iconPopular=Array.isArray(data.popular)?data.popular:[];}
    }catch{state.icons=null;}
    state.iconsLoading=false;
    return state.icons;
  }
  function filteredIcons(){
    const list=state.icons||[];
    const query=state.iconPicker.query.trim().toLowerCase();
    const category=state.iconPicker.category;
    if(!query){
      // Recherche vide : les populaires d'abord, puis le début du
      // catalogue (la grille est plafonnée, on évite 1634 nœuds DOM).
      const popular=(state.iconPopular||[]).map(iconById).filter(Boolean);
      const rest=list.filter(icon=>!(state.iconPopular||[]).includes(icon.id));
      return {icons:[...popular,...rest],popular:true};
    }
    return {icons:list.filter(icon=>(category==="all"||icon.category===category)&&(!query||icon.name.toLowerCase().includes(query)||icon.id.toLowerCase().includes(query))),popular:false};
  }
  function renderIconTypes(){
    const root=$("#icon-types");if(!root)return;
    const categories=[["all","Toutes"],["regular","Contour"],["solid","Plein"],["logos","Logos"]];
    root.innerHTML=categories.map(([id,label])=>`<button type="button" class="font-picker-type-chip${state.iconPicker.category===id?" active":""}" data-category="${id}">${label}</button>`).join("");
    $$(".font-picker-type-chip",root).forEach(chip=>chip.onclick=()=>{state.iconPicker.category=chip.dataset.category;renderIconTypes();renderIconGrid();});
  }
  function renderIconGrid(){
    const grid=$("#icon-grid");if(!grid)return;
    const total=(state.icons||[]).length;
    const {icons}=filteredIcons();
    const shown=icons.slice(0,ICON_GRID_LIMIT);
    grid.innerHTML=shown.map(icon=>`<button type="button" class="icon-item" data-icon="${escapeHTML(icon.id)}" title="${escapeHTML(icon.name)}"><img class="icon-thumb" src="${escapeHTML(iconSvgUrl(icon))}" alt="${escapeHTML(icon.name)}" loading="lazy"></button>`).join("")||`<div class="font-picker-empty">Aucune icône ne correspond à cette recherche.</div>`;
    const count=$("#icon-count");
    if(count)count.textContent=total?`${shown.length} affichée${shown.length>1?"s":""} · ${icons.length} trouvée${icons.length>1?"s":""} · ${total} au total`:"Chargement des icônes…";
    $$(".icon-item",grid).forEach(button=>button.onclick=()=>addIcon(iconById(button.dataset.icon)));
  }
  function initIconPicker(){
    const search=$("#icon-search");
    if(search)search.addEventListener("input",()=>{state.iconPicker.query=search.value;renderIconGrid();});
    renderIconTypes();renderIconGrid();
    loadIconCatalog().then(()=>{if(state.activeTab==="elements"){renderIconTypes();renderIconGrid();}});
  }
  async function addIcon(icon){
    if(!icon)return;
    const key=`${icon.id}:${ICON_DEFAULT_COLOR}`;
    if(placingIcons.has(key))return;
    placingIcons.add(key);
    window.setTimeout(()=>placingIcons.delete(key),10000);
    toast("Ajout de l’icône…");
    try{
      const dataUrl=await iconPngDataUrl(icon,ICON_DEFAULT_COLOR);
      loadCanvasImage(dataUrl,(image)=>{
        placingIcons.delete(key);
        if(!image.width){toast("Cette icône ne peut pas être ouverte.",true);return;}
        const scale=ICON_SIZE/Math.max(image.width,image.height);
        image.set({scaleX:scale,scaleY:scale,src:dataUrl,iconName:icon.name,iconCategory:icon.category,iconColor:ICON_DEFAULT_COLOR,fill:ICON_DEFAULT_COLOR,cornerRadius:0,brightness:1,contrast:1,saturation:1});
        addObject(image);
      });
    }catch(error){placingIcons.delete(key);toast(error.message||"Icône indisponible.",true);}
  }
  async function recolorIcon(object,color){
    // Débattement : le sélecteur de couleur émet à chaque mouvement.
    window.clearTimeout(object.__iconRecolorTimer);
    object.__iconRecolorTimer=window.setTimeout(async ()=>{
      await loadIconCatalog();
      const found=(state.icons||[]).find(item=>item.name===object.iconName&&item.category===object.iconCategory);
      if(!found)return;
      try{
        const dataUrl=await iconPngDataUrl(found,color);
        const loader=new Image();
        loader.onload=()=>{object.setElement(loader);object.set({src:dataUrl,iconColor:color,fill:color});state.canvas.requestRenderAll();snapshot(true);};
        loader.onerror=()=>toast("Couleur non appliquée.",true);
        loader.src=dataUrl;
      }catch{toast("Couleur non appliquée.",true);}
    },120);
  }
  function addPage(copy=false) {
    // On garde l'état d'avant l'ajout et celui d'après : Ctrl+Z
    // retire la page ajoutée, Ctrl+Maj+Z la remet.
    snapshot();
    const source=currentPage();const page=copy?JSON.parse(JSON.stringify(source)):{width:source.width,height:source.height,physicalWidthMm:source.physicalWidthMm,physicalHeightMm:source.physicalHeightMm,background:source.background,objects:[]};
    const index=state.pageIndex+1;
    state.project.pages.splice(index,0,page);state.pageIndex=index;pushHistory();setPage(page,index);markDirty();
  }
  function renderPageList() {
    $("#page-list").innerHTML=state.project.pages.map((page,index)=>`<button class="page-chip${index===state.pageIndex?" active":""}" data-page-index="${index}" title="${escapeHTML(page.name||`Page ${index+1}`)}">${escapeHTML(page.name||`Page ${index+1}`)} · ${page.width}×${page.height}</button>`).join("");
    const count=$("#page-count");if(count)count.textContent=`Pages ${state.pageIndex+1}/${state.project.pages.length}`;
    // Page suivante ne crée plus de page : les boutons se grisent aux extrémités.
    const prevBtn=$("#prev-page"),nextBtn=$("#next-page");
    if(prevBtn)prevBtn.disabled=state.pageIndex<=0;
    if(nextBtn)nextBtn.disabled=state.pageIndex>=state.project.pages.length-1;
    $$("[data-page-index]").forEach(button=>{button.onclick=()=>{storeCurrentPage();setPage(state.project.pages[Number(button.dataset.pageIndex)],Number(button.dataset.pageIndex));};button.oncontextmenu=(event)=>openPageMenu(event,Number(button.dataset.pageIndex));});
    const activeChip=document.querySelector(".page-chip.active");if(activeChip)activeChip.scrollIntoView({inline:"nearest",block:"nearest"});
  }
  // Menu contextuel sur les pages (clic droit sur une pastille) :
  // effacer, dupliquer, déplacer, renommer. Il se ferme en cliquant
  // ailleurs ou avec Échap, et ne déclenche pas le menu du navigateur.
  function closePageMenu() {
    const menu=$("#page-context-menu");if(menu)menu.remove();
    document.removeEventListener("click",closePageMenu);
    document.removeEventListener("keydown",closePageMenuOnEscape);
  }
  function closePageMenuOnEscape(event) { if(event.key==="Escape")closePageMenu(); }
  function openPageMenu(event, index) {
    event.preventDefault();
    closePageMenu();
    storeCurrentPage();setPage(state.project.pages[index],index);
    const menu=document.createElement("div");
    menu.id="page-context-menu";menu.className="page-context-menu";menu.setAttribute("role","menu");
    const first=index===0,last=index===state.project.pages.length-1,only=state.project.pages.length<2;
    menu.innerHTML=`<button type="button" data-action="rename">Renommer</button><button type="button" data-action="duplicate">Dupliquer</button><button type="button" data-action="left"${first?" disabled":""}>Déplacer à gauche</button><button type="button" data-action="right"${last?" disabled":""}>Déplacer à droite</button><button type="button" data-action="delete" class="danger"${only?" disabled":""}>Effacer la page</button>`;
    (document.querySelector(".atelier-scope")||document.body).appendChild(menu);
    menu.style.left=Math.max(8,Math.min(event.clientX,window.innerWidth-menu.offsetWidth-8))+"px";
    menu.style.top=Math.max(8,Math.min(event.clientY,window.innerHeight-menu.offsetHeight-8))+"px";
    menu.addEventListener("click",(e)=>{
      const action=e.target.closest("button")?.dataset.action;if(!action)return;
      closePageMenu();
      if(action==="rename")renamePage();
      else if(action==="duplicate")addPage(true);
      else if(action==="left")movePage(-1);
      else if(action==="right")movePage(1);
      else if(action==="delete")deletePage(true);
    });
    // Différé d'un tour : le clic qui a ouvert le menu ne doit pas
    // le refermer aussitôt.
    window.setTimeout(()=>{document.addEventListener("click",closePageMenu);document.addEventListener("keydown",closePageMenuOnEscape);},0);
  }
  function storeCurrentPage(){
    // Pendant le chargement d'une page, le canvas est vide ou
    // partiel : ne jamais écraser les objets de la page avec ça,
    // sinon la page devient blanche et ses images disparaissent
    // à l'enregistrement suivant.
    if(!state.canvas||state.restoring)return;
    const page=currentPage();page.objects=state.canvas.getObjects().filter(obj=>!obj.isGuide).map(obj=>serializeObject(obj));page.background=state.canvas.backgroundColor||page.background;page.guides=state.guides.map(guide=>({axis:guide.axis,value:guide.value}));}
  function setBackground(color){currentPage().background=color;state.canvas.backgroundColor=color;state.canvas.requestRenderAll();markDirty();snapshot();}
  function resizePage(width,height){const page=currentPage();page.width=width;page.height=height;page.physicalWidthMm=width*25.4/96;page.physicalHeightMm=height*25.4/96;state.canvas.setDimensions({width,height});fitCanvas();updateDimensions();renderPageList();snapshot();}
  // Boîtes de texte (façon Canva) : les poignées convertissent
  // l'échelle en vrai redimensionnement au lieu d'étirer le texte.
  // Poignées latérales : largeur de la boîte, le texte reflue (géré
  // en natif par Fabric via l'action « resizing », pas d'échelle).
  // Coins : taille de police × facteur, largeur ajustée. Haut/bas :
  // taille de police × scaleY, la hauteur suit le contenu.
  function scaleTextbox(event) {
    const object = event.target;
    if (!object || object.type !== "textbox") return;
    const corner = object.__corner || "";
    const sx = object.scaleX || 1, sy = object.scaleY || 1;
    if (sx === 1 && sy === 1) return;
    // Ancre : le coin qui ne doit pas bouger pendant le glissement.
    // Fabric déplace left/top pendant la mise à l'échelle, puis la
    // conversion en taille de police / largeur change les dimensions
    // du cadre : sans ancrage, la boîte dérive (constaté en
    // vérification live : la boîte bougeait pendant un
    // redimensionnement par le coin). Pour les poignées latérales,
    // l'ancre est le coin haut du côté opposé (le haut ne bouge pas
    // quand le texte reflue) ; pour haut/bas, le coin bas/haut opposé.
    object.setCoords();
    const coords = object.aCoords;
    let anchor = "center", anchorPoint = null;
    if (coords) {
      const center = { x: (coords.tl.x + coords.br.x) / 2, y: (coords.tl.y + coords.br.y) / 2 };
      const map = { tl:["br",coords.br], tr:["bl",coords.bl], bl:["tr",coords.tr], br:["tl",coords.tl], ml:["tr",coords.tr], mr:["tl",coords.tl], mt:["bl",coords.bl], mb:["tl",coords.tl] };
      const found = map[corner];
      if (found) { anchor = found[0]; anchorPoint = found[1]; }
      else anchorPoint = center;
    }
    if (corner === "ml" || corner === "mr" || (sx !== 1 && sy === 1)) {
      object.set({ width: Math.max(20, object.width * sx), scaleX: 1, scaleY: 1 });
    } else if (corner === "mt" || corner === "mb" || (sy !== 1 && sx === 1)) {
      object.set({ fontSize: Math.max(4, (object.fontSize || 32) * sy), scaleX: 1, scaleY: 1 });
    } else {
      const factor = sx !== 1 ? sx : sy;
      object.set({ fontSize: Math.max(4, (object.fontSize || 32) * factor), width: Math.max(20, object.width * factor), scaleX: 1, scaleY: 1 });
    }
    object.initDimensions();
    object.setCoords();
    // Recale la boîte pour que le point d'ancrage n'ait pas bougé.
    if (anchorPoint && object.aCoords) {
      const now = object.aCoords;
      const nowMap = { br:now.br, bl:now.bl, tr:now.tr, tl:now.tl, center:{ x:(now.tl.x + now.br.x) / 2, y:(now.tl.y + now.br.y) / 2 } };
      const nowPoint = nowMap[anchor] || nowMap.center;
      object.left += anchorPoint.x - nowPoint.x;
      object.top += anchorPoint.y - nowPoint.y;
      object.setCoords();
    }
  }
  function snapObject(event) {
    const target=event.target,page=currentPage(),threshold=8/state.zoom,lines=[];
    const left=target.left,top=target.top,w=target.getScaledWidth(),h=target.getScaledHeight();
    const xPoints=[left,left+w/2,left+w],yPoints=[top,top+h/2,top+h];
    const xTargets=[0,page.width/2,page.width],yTargets=[0,page.height/2,page.height];
    for(const other of state.canvas.getObjects()){if(other===target||other.isGuide)continue;const ow=other.getScaledWidth(),oh=other.getScaledHeight();xTargets.push(other.left,other.left+ow/2,other.left+ow);yTargets.push(other.top,other.top+oh/2,other.top+oh);}
    // Magnétisme des repères persistants (quand les règles sont visibles).
    if (state.rulersVisible) for (const guide of state.guides) { if (guide.axis === "x") xTargets.push(guide.value); else yTargets.push(guide.value); }
    let dx=0,dy=0,bestX=threshold,bestY=threshold,xGuide=null,yGuide=null;
    for(const x of xPoints)for(const to of xTargets){const delta=to-x;if(Math.abs(delta)<bestX){bestX=Math.abs(delta);dx=delta;xGuide=to;}}
    for(const y of yPoints)for(const to of yTargets){const delta=to-y;if(Math.abs(delta)<bestY){bestY=Math.abs(delta);dy=delta;yGuide=to;}}
    if(bestX<threshold)target.left+=dx;if(bestY<threshold)target.top+=dy;
    if(xGuide!==null)lines.push({axis:"x",value:xGuide});if(yGuide!==null)lines.push({axis:"y",value:yGuide});
    state.snapLines=lines;drawGuides(lines);
  }
  // Rafraîchit les valeurs numériques du panneau propriétés pendant
  // un déplacement / redimensionnement, sans reconstruire le panneau
  // (une reconstruction volerait le focus du champ en cours
  // d'édition). Appelé sur object:moving, object:scaling et
  // rotating : avant, les valeurs ne se mettaient à jour qu'après
  // une nouvelle sélection de l'élément.
  let panelRefreshQueued = false;
  function refreshPanelValues() {
    if (panelRefreshQueued) return;
    panelRefreshQueued = true;
    window.requestAnimationFrame(() => {
      panelRefreshQueued = false;
      const root = $("#properties-content"); if (!root) return;
      const objects = activeObjects(); if (!objects.length) return;
      const object = objects[0];
      const setVal = (prop, value) => { const input = root.querySelector(`[data-prop="${prop}"]`); if (input && document.activeElement !== input) input.value = value; };
      setVal("left", Math.round(object.left)); setVal("top", Math.round(object.top));
      setVal("width", Math.round(object.getScaledWidth())); setVal("height", Math.round(object.getScaledHeight()));
      setVal("angle", Math.round(object.angle || 0)); setVal("opacityPercent", Math.round((object.opacity ?? 1) * 100));
      if (object.type === "textbox") setVal("fontSize", Math.round(object.fontSize || 32));
    });
  }
  // Rotation par pas de 15° quand Maj est enfoncée pendant le
  // glissement (façon Canva). Le vendeur Fabric ne déclenche pas
  // "object:rotating" : l'évènement est "rotating".
  function snapRotation(event) {
    const object = event && event.target;
    if (!object) return;
    const shift = (event.e && event.e.shiftKey) || state.shiftDown;
    if (!shift) return;
    const snapped = Math.round((object.angle || 0) / 15) * 15;
    if (snapped !== object.angle) { object.angle = snapped; object.setCoords(); }
  }
  // --- Rognage d'image (fractions de la source) ------------------
  // Le rognage est stocké en fractions (cropL/T/R/B, 0 à 1) de
  // l'image source : l'élément affiché peut être une version réduite
  // (3000 px max) alors que l'export recharge l'originale en pleine
  // résolution — des pixels absolus ne survivraient pas au
  // rechargement. cropX/cropY/width/height (pixels de l'élément)
  // sont recalculés à chaque fois à partir des fractions.
  function cropFractions(object) {
    return {
      l: typeof object.cropL === "number" ? object.cropL : 0,
      t: typeof object.cropT === "number" ? object.cropT : 0,
      r: typeof object.cropR === "number" ? object.cropR : 1,
      b: typeof object.cropB === "number" ? object.cropB : 1,
    };
  }
  function cropNaturalSize(object) {
    const el = object.getElement && object.getElement();
    const f = cropFractions(object);
    const nw = (el && el.naturalWidth) || object.width || 1;
    const nh = (el && el.naturalHeight) || object.height || 1;
    // Si l'objet a déjà été rogné, width/height sont les dimensions
    // rognées : la taille naturelle se retrouve par les fractions.
    const spanX = Math.max(0.01, f.r - f.l), spanY = Math.max(0.01, f.b - f.t);
    return { w: (f.r < 1 || f.l > 0) ? object.width / spanX : nw, h: (f.b < 1 || f.t > 0) ? object.height / spanY : nh };
  }
  // Après un rechargement (loadFromJSON), l'élément est l'originale
  // en pleine résolution : on recalcule cropX/cropY/width/height
  // depuis les fractions, en gardant le cadre affiché identique.
  function normalizeCrop(object) {
    const f = cropFractions(object);
    const el = object.getElement && object.getElement();
    // Élément pas encore chargé (largeur naturelle à 0) : les valeurs
    // sérialisées sont déjà dans l'espace de l'élément, on les garde.
    if (!el || !el.naturalWidth || !el.naturalHeight) return;
    const nw = el.naturalWidth, nh = el.naturalHeight;
    const frameW = object.width * (object.scaleX || 1), frameH = object.height * (object.scaleY || 1);
    if (f.l === 0 && f.t === 0 && f.r === 1 && f.b === 1) {
      // Image jamais rognée mais rechargée en pleine résolution :
      // l'éditeur avait réduit l'élément à 3000 px max, alors que
      // les dimensions sérialisées restaient celles de la version
      // réduite — l'image n'affichait que son coin haut-gauche et
      // semblait s'être rognée toute seule. On remet width/height à
      // la taille naturelle en gardant le cadre affiché identique.
      if (object.width !== nw || object.height !== nh) {
        object.set({ cropX: 0, cropY: 0, width: nw, height: nh, scaleX: frameW / nw, scaleY: frameH / nh });
        object.setCoords();
      }
      return;
    }
    object.set({
      cropX: f.l * nw, cropY: f.t * nh,
      width: (f.r - f.l) * nw, height: (f.b - f.t) * nh,
      scaleX: frameW / Math.max(1, (f.r - f.l) * nw), scaleY: frameH / Math.max(1, (f.b - f.t) * nh),
    });
    object.setCoords();
  }
  function enterCropMode(object) {
    if (!object || object.type !== "image" || object.iconName) return;
    exitCropMode(true);
    const f = cropFractions(object);
    const nat = cropNaturalSize(object);
    state.cropStart = {
      left: object.left, top: object.top, angle: object.angle || 0,
      frameW: object.width * (object.scaleX || 1), frameH: object.height * (object.scaleY || 1),
      width: object.width, height: object.height,
      scaleX: object.scaleX || 1, scaleY: object.scaleY || 1,
      cropL: f.l, cropT: f.t, cropR: f.r, cropB: f.b, natW: nat.w, natH: nat.h,
      lockMovementX: !!object.lockMovementX, lockMovementY: !!object.lockMovementY, lockRotation: !!object.lockRotation,
      cx: object.getCenterPoint().x, cy: object.getCenterPoint().y,
    };
    state.cropping = object;
    object.set({ lockMovementX: true, lockMovementY: true, lockRotation: true });
    object.setControlsVisibility({ mtr: false });
    object.setCoords(); state.canvas.requestRenderAll(); updateProperties();
    toast("Mode rognage : glissez les poignées, puis Appliquer.");
  }
  function exitCropMode(apply) {
    const object = state.cropping, start = state.cropStart;
    state.cropping = null; state.cropStart = null;
    if (!object || !start) return;
    if (!apply) {
      // Retour exact à l'état d'entrée : width/height sont en unités
      // d'élément, pas en pixels de source (une image Photos fait
      // 360×280 affichés pour 900×700 de source — restaurer
      // span × natW laisserait le cadre à 900×700).
      object.set({
        cropL: start.cropL, cropT: start.cropT, cropR: start.cropR, cropB: start.cropB,
        cropX: start.cropL * start.natW, cropY: start.cropT * start.natH,
        width: start.width, height: start.height,
        scaleX: start.scaleX, scaleY: start.scaleY, left: start.left, top: start.top, angle: start.angle,
      });
      object.setCoords(); snapshot();
    }
    object.set({ lockMovementX: start.lockMovementX, lockMovementY: start.lockMovementY, lockRotation: start.lockRotation });
    object.setControlsVisibility({ mtr: true });
    object.setCoords(); state.canvas.requestRenderAll(); updateProperties();
  }
  // Pendant le rognage, les poignées d'échelle ne redimensionnent
  // plus le cadre : elles déplacent la fenêtre visible dans l'image.
  // Le cadre garde son échelle d'origine ; la poignée tirée indique
  // quel bord se referme (l'autre bord reste fixe).
  // Pendant le rognage, les poignées d'échelle ne redimensionnent
  // plus le cadre : elles déplacent la fenêtre visible dans l'image.
  // Le cadre suit le pointeur, et non scaleX : Fabric recalcule
  // l'échelle à partir de la largeur courante, que ce gestionnaire
  // réécrit à chaque évènement — s'appuyer dessus faisait exploser
  // le cadre (par exemple 360×280 devenu 665×700). La fenêtre est
  // exprimée en fractions de la source ; la taille affichée du cadre
  // reste celle tirée par le pointeur.
  function cropScaling(event) {
    const object = event.target;
    if (!state.cropping || object !== state.cropping) return;
    const start = state.cropStart;
    const corner = object.__corner || "";
    const domEvent = event.e;
    if (!domEvent || !state.canvas) return;
    const pointer = state.canvas.getPointer(domEvent);
    if (!pointer) return;
    const leftSide = corner === "ml" || corner === "tl" || corner === "bl";
    const rightSide = corner === "mr" || corner === "tr" || corner === "br";
    const topSide = corner === "mt" || corner === "tl" || corner === "tr";
    const bottomSide = corner === "mb" || corner === "bl" || corner === "br";
    if (!leftSide && !rightSide && !topSide && !bottomSide) return;
    // Pointeur dans le repère local de l'objet (centre = 0, axes
    // tournés de l'angle de l'objet), en pixels de page.
    const rad = ((start.angle || 0) * Math.PI) / 180, cos = Math.cos(rad), sin = Math.sin(rad);
    const dx = pointer.x - start.cx, dy = pointer.y - start.cy;
    const u = dx * cos + dy * sin, v = -dx * sin + dy * cos;
    // Largeur affichée de l'image entière (le cadre d'entrée n'en
    // montre qu'une fraction si l'objet était déjà rogné).
    const spanX0 = Math.max(0.01, start.cropR - start.cropL), spanY0 = Math.max(0.01, start.cropB - start.cropT);
    const fullW = start.frameW / spanX0, fullH = start.frameH / spanY0;
    // Cadre tiré : le bord opposé à la poignée reste fixe.
    let dragW = start.frameW, dragH = start.frameH;
    if (leftSide) dragW = start.frameW / 2 - u;
    else if (rightSide) dragW = start.frameW / 2 + u;
    if (topSide) dragH = start.frameH / 2 - v;
    else if (bottomSide) dragH = start.frameH / 2 + v;
    const MIN_FRAC = 0.08;
    dragW = Math.max(MIN_FRAC * fullW, Math.min(fullW, dragW));
    dragH = Math.max(MIN_FRAC * fullH, Math.min(fullH, dragH));
    const spanX = dragW / fullW, spanY = dragH / fullH;
    let cropL = start.cropL, cropR = start.cropR, cropT = start.cropT, cropB = start.cropB;
    if (leftSide) cropL = start.cropR - spanX;
    else if (rightSide) cropR = start.cropL + spanX;
    if (topSide) cropT = start.cropB - spanY;
    else if (bottomSide) cropB = start.cropT + spanY;
    const newFrameW = spanX * fullW, newFrameH = spanY * fullH;
    // Le centre suit le bord tiré (moitié du rétrécissement réel,
    // le long des axes locaux de l'objet, pour supporter la rotation).
    const actualShrinkX = start.frameW - newFrameW, actualShrinkY = start.frameH - newFrameH;
    const moveX = leftSide ? actualShrinkX / 2 : rightSide ? -actualShrinkX / 2 : 0;
    const moveY = topSide ? actualShrinkY / 2 : bottomSide ? -actualShrinkY / 2 : 0;
    const cx = start.cx + moveX * cos - moveY * sin;
    const cy = start.cy + moveX * sin + moveY * cos;
    // Chez Fabric, width/height sont à la fois la fenêtre source
    // (cropX/cropY/width/height, en pixels de la source) et la boîte
    // affichée : l'échelle est donc recalculée pour que la boîte
    // affichée égale le cadre tiré (width × scaleX = newFrameW).
    object.set({
      cropL, cropT, cropR, cropB,
      cropX: cropL * start.natW, cropY: cropT * start.natH,
      width: spanX * start.natW, height: spanY * start.natH,
      scaleX: newFrameW / Math.max(1, spanX * start.natW),
      scaleY: newFrameH / Math.max(1, spanY * start.natH),
      left: cx - (newFrameW / 2) * cos + (newFrameH / 2) * sin,
      top: cy - (newFrameW / 2) * sin - (newFrameH / 2) * cos,
    });
    object.setCoords();
  }
  // --- Alignement et distribution --------------------------------
  function alignObjects(mode, scope) {
    const objects = activeObjects(); if (!objects.length) return;
    const page = currentPage();
    let ref;
    if (scope === "page") ref = { left: 0, top: 0, width: page.width, height: page.height };
    else {
      const boxes = objects.map((o) => ({ l: o.left, t: o.top, r: o.left + o.getScaledWidth(), b: o.top + o.getScaledHeight() }));
      const left = Math.min(...boxes.map((b) => b.l)), top = Math.min(...boxes.map((b) => b.t));
      ref = { left, top, width: Math.max(...boxes.map((b) => b.r)) - left, height: Math.max(...boxes.map((b) => b.b)) - top };
    }
    for (const object of objects) {
      const w = object.getScaledWidth(), h = object.getScaledHeight();
      if (mode === "left") object.left = ref.left;
      else if (mode === "center") object.left = ref.left + (ref.width - w) / 2;
      else if (mode === "right") object.left = ref.left + ref.width - w;
      else if (mode === "top") object.top = ref.top;
      else if (mode === "middle") object.top = ref.top + (ref.height - h) / 2;
      else if (mode === "bottom") object.top = ref.top + ref.height - h;
      object.setCoords();
    }
    state.canvas.requestRenderAll(); snapshot(); updateProperties();
  }
  function distributeObjects(axis) {
    const objects = activeObjects();
    if (objects.length < 3) { toast("Sélectionnez au moins 3 éléments pour distribuer.", true); return; }
    const size = (o) => axis === "x" ? o.getScaledWidth() : o.getScaledHeight();
    const pos = (o) => axis === "x" ? o.left : o.top;
    const center = (o) => pos(o) + size(o) / 2;
    const sorted = [...objects].sort((a, b) => center(a) - center(b));
    const spanStart = pos(sorted[0]), spanEnd = pos(sorted[sorted.length - 1]) + size(sorted[sorted.length - 1]);
    const totalSize = sorted.reduce((sum, o) => sum + size(o), 0);
    const gap = (spanEnd - spanStart - totalSize) / (sorted.length - 1);
    if (gap < 0) { toast("Les éléments se chevauchent trop pour espacer également.", true); return; }
    let at = spanStart;
    sorted.forEach((o) => { if (axis === "x") o.left = at; else o.top = at; at += size(o) + gap; o.setCoords(); });
    state.canvas.requestRenderAll(); snapshot(); updateProperties();
  }
  // --- Redimensionner le design ----------------------------------
  // Change les dimensions de la page en replaçant les éléments
  // proportionnellement (façon Canva) : positions et échelles sont
  // multipliées par le rapport, les textes suivent (largeur × sx,
  // corps × sy, le texte reflue). Les repères suivent aussi.
  function resizeDesign(width, height) {
    const page = currentPage();
    width = Math.max(1, Math.min(6000, Math.round(width))); height = Math.max(1, Math.min(6000, Math.round(height)));
    const sx = width / page.width, sy = height / page.height;
    if (!isFinite(sx) || !isFinite(sy) || sx <= 0 || sy <= 0) return;
    for (const object of state.canvas.getObjects()) {
      if (object.isGuide) continue;
      object.left *= sx; object.top *= sy;
      if (["i-text", "textbox", "text"].includes(object.type)) {
        object.width = Math.max(20, object.width * sx);
        object.fontSize = Math.max(4, (object.fontSize || 32) * sy);
        object.initDimensions();
      } else {
        object.scaleX *= sx; object.scaleY *= sy;
      }
      object.setCoords();
    }
    for (const guide of state.guides) guide.value *= (guide.axis === "x" ? sx : sy);
    resizePage(width, height);
    toast(`Design redimensionné : ${width} × ${height} px.`);
  }
  // --- Copier / coller le style ----------------------------------
  function copyStyle() {
    const objects = activeObjects();
    if (!objects.length) { toast("Sélectionnez un élément pour copier son style.", true); return; }
    const o = objects[0];
    state.styleClipboard = {
      fill: o.fill, stroke: o.stroke, strokeWidth: o.strokeWidth,
      fontFamily: o.fontFamily, fontSize: o.fontSize, fontWeight: o.fontWeight, fontStyle: o.fontStyle,
      underline: o.underline, textAlign: o.textAlign, lineHeight: o.lineHeight, letterSpacing: o.letterSpacing,
      brightness: o.brightness, contrast: o.contrast, saturation: o.saturation, grayscale: o.grayscale, sepia: o.sepia,
      iconColor: o.iconColor,
    };
    updateProperties();
    toast("Style copié.");
  }
  function pasteStyle() {
    const objects = activeObjects();
    if (!state.styleClipboard) { toast("Copiez d’abord un style.", true); return; }
    if (!objects.length) { toast("Sélectionnez un élément pour coller le style.", true); return; }
    const s = state.styleClipboard;
    for (const o of objects) {
      if (o.type === "image" && o.iconName) {
        if (s.fill) { o.set({ fill: s.fill, iconColor: s.fill }); recolorIcon(o, s.fill); }
        o.setCoords(); continue;
      }
      if (["i-text", "textbox", "text"].includes(o.type)) {
        if (s.fontFamily) o.set("fontFamily", s.fontFamily);
        if (s.fontSize) o.set("fontSize", s.fontSize);
        if (s.fontWeight) o.set("fontWeight", s.fontWeight);
        if (s.fontStyle) o.set("fontStyle", s.fontStyle);
        if (s.underline !== undefined) o.set("underline", s.underline);
        if (s.textAlign) o.set("textAlign", s.textAlign);
        if (s.lineHeight) o.set("lineHeight", s.lineHeight);
        if (s.letterSpacing !== undefined) o.set("letterSpacing", s.letterSpacing);
        if (s.fill) o.set("fill", s.fill);
        o.initDimensions();
      } else if (o.type === "image") {
        if (s.brightness !== undefined) o.brightness = s.brightness;
        if (s.contrast !== undefined) o.contrast = s.contrast;
        if (s.saturation !== undefined) o.saturation = s.saturation;
        if (s.grayscale !== undefined) o.grayscale = s.grayscale;
        if (s.sepia !== undefined) o.sepia = s.sepia;
        applyImagePreview(o);
      } else {
        if (s.fill) o.set("fill", s.fill);
        if (s.stroke !== undefined) o.set("stroke", s.stroke);
        if (s.strokeWidth !== undefined) o.set("strokeWidth", s.strokeWidth);
      }
      o.setCoords();
    }
    state.canvas.requestRenderAll(); snapshot(); updateProperties();
    toast("Style collé.");
  }
  // --- Zoom sur la sélection --------------------------------------
  function zoomToSelection() {
    const objects = activeObjects();
    if (!objects.length) { toast("Sélectionnez un élément pour zoomer dessus.", true); return; }
    const target = state.canvas.getActiveObject();
    const rect = target.getBoundingRect(true, true);
    const viewport = $("#canvas-viewport");
    const pad = 80;
    const zoom = Math.max(0.12, Math.min(2.5, Math.min((viewport.clientWidth - pad) / Math.max(1, rect.width), (viewport.clientHeight - pad) / Math.max(1, rect.height))));
    setZoom(zoom);
    const wrap = $("#canvas-wrap");
    // Centre la sélection : la position de la planche dans le contenu
    // défilant se lit sur les rectangles (le défilement fausse les
    // offsets, l'offsetParent de la planche n'est pas le viewport).
    const viewportRect = viewport.getBoundingClientRect(), wrapRect = wrap.getBoundingClientRect();
    const wrapLeft = wrapRect.left - viewportRect.left + viewport.scrollLeft;
    const wrapTop = wrapRect.top - viewportRect.top + viewport.scrollTop;
    const centerX = (rect.left + rect.width / 2) * zoom, centerY = (rect.top + rect.height / 2) * zoom;
    viewport.scrollLeft = Math.max(0, wrapLeft + centerX - viewport.clientWidth / 2);
    viewport.scrollTop = Math.max(0, wrapTop + centerY - viewport.clientHeight / 2);
  }
  // --- Règles et repères ------------------------------------------
  function rulersOverlay() {
    let overlay = $("#rulers-overlay");
    if (overlay) return overlay;
    const workspace = document.querySelector(".workspace");
    if (!workspace) return null;
    overlay = document.createElement("div");
    overlay.id = "rulers-overlay"; overlay.className = "rulers-overlay"; overlay.hidden = true;
    overlay.innerHTML = `<canvas id="ruler-top" class="ruler-strip ruler-top" title="Glissez vers le bas pour créer un repère horizontal"></canvas><canvas id="ruler-left" class="ruler-strip ruler-left" title="Glissez vers la droite pour créer un repère vertical"></canvas>`;
    workspace.appendChild(overlay);
    const top = $("#ruler-top", overlay), left = $("#ruler-left", overlay);
    top.addEventListener("pointerdown", (event) => startGuideFromRuler(event, "y"));
    left.addEventListener("pointerdown", (event) => startGuideFromRuler(event, "x"));
    return overlay;
  }
  function drawRulers() {
    const overlay = $("#rulers-overlay");
    if (!overlay || !state.rulersVisible || !state.canvas) { if (overlay) overlay.hidden = !state.rulersVisible; return; }
    const viewport = $("#canvas-viewport"), wrap = $("#canvas-wrap");
    if (!viewport || !wrap) return;
    overlay.hidden = false;
    overlay.style.top = `${viewport.offsetTop}px`; overlay.style.left = `${viewport.offsetLeft}px`;
    overlay.style.width = `${viewport.offsetWidth}px`; overlay.style.height = `${viewport.offsetHeight}px`;
    const viewportRect = viewport.getBoundingClientRect(), wrapRect = wrap.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const drawStrip = (canvas, horizontal) => {
      const rect = canvas.getBoundingClientRect();
      canvas.width = Math.max(1, Math.round(rect.width * dpr)); canvas.height = Math.max(1, Math.round(rect.height * dpr));
      const ctx = canvas.getContext("2d");
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, rect.width, rect.height);
      ctx.fillStyle = "rgba(255,255,255,0.55)"; ctx.strokeStyle = "rgba(255,255,255,0.55)"; ctx.font = "9px Manrope, sans-serif";
      // La bande commence 22 px après le bord du viewport : on
      // décale l'origine d'autant, sinon les graduations sont
      // décalées de 22 px par rapport à la page.
      const origin = (horizontal ? wrapRect.left - viewportRect.left : wrapRect.top - viewportRect.top) - 22;
      const size = horizontal ? currentPage().width : currentPage().height;
      const length = horizontal ? rect.width : rect.height;
      for (let value = 0; value <= size; value += 10) {
        const pos = origin + value * state.zoom;
        if (pos < 0 || pos > length) continue;
        const major = value % 100 === 0, mid = value % 50 === 0;
        const tick = major ? (horizontal ? 12 : 12) : mid ? 8 : 4;
        ctx.beginPath();
        if (horizontal) { ctx.moveTo(pos, 22 - tick); ctx.lineTo(pos, 22); } else { ctx.moveTo(22 - tick, pos); ctx.lineTo(22, pos); }
        ctx.stroke();
        if (major) {
          ctx.save();
          if (horizontal) ctx.fillText(String(value), pos + 3, 10);
          else { ctx.translate(10, pos + 3); ctx.rotate(-Math.PI / 2); ctx.fillText(String(value), 0, 0); }
          ctx.restore();
        }
      }
    };
    drawStrip($("#ruler-top", overlay), true);
    drawStrip($("#ruler-left", overlay), false);
    updateClearGuidesButton();
  }
  function setRulersVisible(visible) {
    state.rulersVisible = visible;
    const button = $("#rules-toggle");
    if (button) button.classList.toggle("active", visible);
    rulersOverlay();
    drawRulers(); drawGuides();
    if (!visible) state.guideDrag = null;
    updateClearGuidesButton();
  }
  function updateClearGuidesButton() {
    const button = $("#clear-guides");
    if (button) button.hidden = !(state.rulersVisible && state.guides.length > 0);
  }
  function clearGuides() {
    state.guides = []; currentPage().guides = [];
    drawGuides(); drawRulers(); snapshot(); updateClearGuidesButton();
    toast("Repères effacés.");
  }
  // Crée un repère en glissant depuis une règle (façon Canva).
  function startGuideFromRuler(event, axis) {
    event.preventDefault();
    const page = currentPage();
    const wrapRect = $("#canvas-wrap").getBoundingClientRect();
    const value = axis === "y" ? (event.clientY - wrapRect.top) / state.zoom : (event.clientX - wrapRect.left) / state.zoom;
    const guide = { axis, value };
    state.guides.push(guide);
    state.guideDrag = { axis, index: state.guides.length - 1, created: true };
    drawGuides();
    const move = (ev) => {
      const rect = $("#canvas-wrap").getBoundingClientRect();
      guide.value = axis === "y" ? (ev.clientY - rect.top) / state.zoom : (ev.clientX - rect.left) / state.zoom;
      drawGuides();
    };
    const up = () => {
      document.removeEventListener("pointermove", move);
      document.removeEventListener("pointerup", up);
      state.guideDrag = null;
      const max = axis === "y" ? page.height : page.width;
      if (guide.value < 0 || guide.value > max) state.guides.splice(state.guides.indexOf(guide), 1);
      else { currentPage().guides = state.guides.map((g) => ({ axis: g.axis, value: g.value })); snapshot(); }
      drawGuides(); drawRulers();
    };
    document.addEventListener("pointermove", move);
    document.addEventListener("pointerup", up);
  }
  // Déplace un repère existant (ou double-clic pour le supprimer).
  // Écouté en capture sur le viewport : l'évènement est arrêté avant
  // Fabric, sinon le clic démarrerait une sélection.
  function guidePointerDown(event) {
    if (!state.rulersVisible || !state.canvas || state.guideDrag) return;
    const pointer = state.canvas.getPointer(event);
    const tolerance = 6 / state.zoom;
    const index = state.guides.findIndex((g) => g.axis === "x" ? Math.abs(pointer.x - g.value) < tolerance : Math.abs(pointer.y - g.value) < tolerance);
    if (index < 0) return;
    event.preventDefault(); event.stopPropagation();
    const guide = state.guides[index];
    state.guideDrag = { axis: guide.axis, index, created: false };
    const move = (ev) => {
      const rect = $("#canvas-wrap").getBoundingClientRect();
      guide.value = guide.axis === "y" ? (ev.clientY - rect.top) / state.zoom : (ev.clientX - rect.left) / state.zoom;
      drawGuides();
    };
    const up = () => {
      document.removeEventListener("pointermove", move);
      document.removeEventListener("pointerup", up);
      state.guideDrag = null;
      const page = currentPage(), max = guide.axis === "y" ? page.height : page.width;
      if (guide.value < 0 || guide.value > max) state.guides.splice(index, 1);
      currentPage().guides = state.guides.map((g) => ({ axis: g.axis, value: g.value }));
      snapshot(); drawGuides(); drawRulers();
    };
    document.addEventListener("pointermove", move);
    document.addEventListener("pointerup", up);
  }
  function guidePointerMove(event) {
    if (!state.rulersVisible || !state.canvas || state.guideDrag) return;
    const pointer = state.canvas.getPointer(event);
    const tolerance = 6 / state.zoom;
    const guide = state.guides.find((g) => g.axis === "x" ? Math.abs(pointer.x - g.value) < tolerance : Math.abs(pointer.y - g.value) < tolerance);
    // Au survol d'un repère seulement : sinon on laisse Fabric gérer
    // son propre curseur (survol d'objet, poignées…).
    if (guide) state.canvas.upperCanvasEl.style.cursor = guide.axis === "x" ? "ew-resize" : "ns-resize";
  }
  function guideDoubleClick(event) {
    if (!state.rulersVisible || !state.canvas) return;
    const pointer = state.canvas.getPointer(event);
    const tolerance = 6 / state.zoom;
    const index = state.guides.findIndex((g) => g.axis === "x" ? Math.abs(pointer.x - g.value) < tolerance : Math.abs(pointer.y - g.value) < tolerance);
    if (index < 0) return;
    event.preventDefault(); event.stopPropagation();
    state.guides.splice(index, 1);
    currentPage().guides = state.guides.map((g) => ({ axis: g.axis, value: g.value }));
    snapshot(); drawGuides(); drawRulers();
    toast("Repère supprimé.");
  }
  // Polices : catalogue de 108 polices (8 d'origine + 100 Google Fonts)
  // et chargement a la demande. Une police Google n'est telechargee
  // que quand on l'aperc oit ou qu'on l'applique : jamais les 100
  // d'un coup. Les aperçus se chargent quand la ligne devient visible.
  const BUILT_IN_FONTS = [
    {name:"Manrope",type:"sans",google:true,weights:[400,700],italic:false},
    {name:"DM Sans",type:"sans",google:true,weights:[400,700],italic:true},
    {name:"Georgia",type:"serif",google:false,weights:[400,700],italic:true},
    {name:"Arial",type:"sans",google:false,weights:[400,700],italic:true},
    {name:"Times New Roman",type:"serif",google:false,weights:[400,700],italic:true},
    {name:"Courier New",type:"monospace",google:false,weights:[400,700],italic:true},
    {name:"Trebuchet MS",type:"sans",google:false,weights:[400,700],italic:true},
    {name:"Verdana",type:"sans",google:false,weights:[400,700],italic:true},
  ];
  const FONT_TYPE_LABELS = {all:"Toutes",serif:"Serif",sans:"Sans-serif",handwriting:"Manuscrit",monospace:"Monospace",display:"Décoratif"};
  const loadedGoogleFonts = new Set();
  let fontPreviewObserver = null;
  function fontByName(name){const list=state.fonts||BUILT_IN_FONTS;const wanted=(name||"").toLowerCase();return list.find(font=>font.name.toLowerCase()===wanted)||null;}
  async function loadFontCatalog(){
    if(state.fonts||state.fontsLoading)return state.fonts;
    state.fontsLoading=true;
    try{
      const response=await fetch("/api/atelier/fonts");
      if(!response.ok)throw new Error("Catalogue indisponible.");
      const data=await response.json();
      if(Array.isArray(data.fonts)&&data.fonts.length)state.fonts=data.fonts;
    }catch{state.fonts=null;}
    state.fontsLoading=false;
    return state.fonts;
  }
  function googleFontCssUrl(font){
    const family=font.name.replace(/ /g,"+");
    if(font.italic)return `https://fonts.googleapis.com/css2?family=${family}:ital,wght@0,${font.weights.join(";0,")};1,${font.weights.join(";1,")}&display=swap`;
    return `https://fonts.googleapis.com/css2?family=${family}:wght@${font.weights.join(";")}&display=swap`;
  }
  async function ensureGoogleFont(font,weight){
    if(!font||!font.google)return true;
    if(!loadedGoogleFonts.has(font.name)){
      const link=document.createElement("link");
      link.rel="stylesheet";link.href=googleFontCssUrl(font);link.dataset.font=font.name;
      document.head.appendChild(link);loadedGoogleFonts.add(font.name);
    }
    try{
      const wanted=weight||400;
      await document.fonts.load(`${wanted} 16px "${font.name}"`);
      await document.fonts.load(`16px "${font.name}"`);
      return document.fonts.check(`${wanted} 16px "${font.name}"`)||document.fonts.check(`16px "${font.name}"`);
    }catch{return false;}
  }
  async function applyFontFamily(name,objects){
    const font=fontByName(name);
    if(font&&font.google){
      const weight=objects[0]&&objects[0].fontWeight==="bold"?700:400;
      const ok=await ensureGoogleFont(font,weight);
      if(!ok)toast("Police indisponible (hors ligne ?), repli appliqué.",true);
    }
    for(const object of objects){object.set("fontFamily",name);if(object.type==="textbox")object.initDimensions();object.setCoords();}
    state.canvas.requestRenderAll();snapshot(true);updateProperties();
  }
  function createFontPickerPanel(){
    const scope=document.querySelector(".atelier-scope");
    if(!scope||$("#font-picker-panel"))return;
    const panel=document.createElement("div");
    panel.id="font-picker-panel";panel.className="font-picker-panel";panel.hidden=true;
    panel.innerHTML=`<input id="font-picker-search" class="font-picker-search" type="search" placeholder="Rechercher une police…" aria-label="Rechercher une police"><div id="font-picker-types" class="font-picker-types"></div><div id="font-picker-list" class="font-picker-list" role="listbox" aria-label="Polices"></div><div id="font-picker-count" class="font-picker-count"></div>`;
    scope.appendChild(panel);
    const search=$("#font-picker-search",panel);
    search.addEventListener("input",()=>{state.fontPicker.query=search.value;renderFontPickerList();});
    search.addEventListener("keydown",(event)=>{event.stopPropagation();});
    panel.addEventListener("pointerdown",(event)=>{event.stopPropagation();});
  }
  function filteredFonts(){
    const list=state.fonts||BUILT_IN_FONTS;
    const query=state.fontPicker.query.trim().toLowerCase();
    return list.filter(font=>(state.fontPicker.type==="all"||font.type===state.fontPicker.type)&&(!query||font.name.toLowerCase().includes(query)));
  }
  function renderFontPickerTypes(){
    const root=$("#font-picker-types");if(!root)return;
    root.innerHTML=Object.entries(FONT_TYPE_LABELS).map(([id,label])=>`<button type="button" class="font-picker-type-chip${state.fontPicker.type===id?" active":""}" data-type="${id}">${label}</button>`).join("");
    $$(".font-picker-type-chip",root).forEach(chip=>chip.onclick=()=>{state.fontPicker.type=chip.dataset.type;renderFontPickerTypes();renderFontPickerList();});
  }
  function renderFontPickerList(){
    const listEl=$("#font-picker-list");if(!listEl)return;
    const current=(activeObjects()[0]&&activeObjects()[0].fontFamily)||"Manrope";
    const fonts=filteredFonts();
    listEl.innerHTML=fonts.map(font=>`<button type="button" class="font-picker-item${font.name===current?" selected":""}" role="option" aria-selected="${font.name===current}" data-font="${escapeHTML(font.name)}" style="font-family:'${escapeHTML(font.name)}',sans-serif"><span>${escapeHTML(font.name)}</span><span class="font-picker-item-type">${escapeHTML(FONT_TYPE_LABELS[font.type]||font.type)}</span></button>`).join("")||`<div class="font-picker-empty">Aucune police ne correspond à cette recherche.</div>`;
    const count=$("#font-picker-count");
    if(count)count.textContent=`${fonts.length} police${fonts.length>1?"s":""} · ${(state.fonts||BUILT_IN_FONTS).length} au total`;
    if(fontPreviewObserver)fontPreviewObserver.disconnect();
    fontPreviewObserver=new IntersectionObserver((entries)=>{
      for(const entry of entries){
        if(!entry.isIntersecting)continue;
        const font=fontByName(entry.target.dataset.font);
        fontPreviewObserver.unobserve(entry.target);
        if(font)ensureGoogleFont(font,400);
      }
    },{root:listEl,rootMargin:"80px"});
    $$(".font-picker-item",listEl).forEach(item=>{
      fontPreviewObserver.observe(item);
      item.onclick=()=>{
        const objects=activeObjects();
        closeFontPicker();
        if(objects.length)applyFontFamily(item.dataset.font,objects);
      };
    });
  }
  function positionFontPicker(){
    const button=$("#font-picker-button"),panel=$("#font-picker-panel");
    if(!button||!panel)return;
    const rect=button.getBoundingClientRect();
    const width=Math.min(300,Math.max(rect.width+48,240));
    const left=Math.max(8,Math.min(rect.left,window.innerWidth-width-8));
    const height=Math.min(340,Math.floor(window.innerHeight*0.62));
    const openBelow=window.innerHeight-rect.bottom>=260||rect.top<300;
    panel.style.width=`${width}px`;panel.style.left=`${left}px`;panel.style.maxHeight=`${height}px`;
    panel.style.top=openBelow?`${rect.bottom+6}px`:`${Math.max(8,rect.top-height-6)}px`;
  }
  function openFontPicker(){
    const panel=$("#font-picker-panel");if(!panel)return;
    state.fontPicker.open=true;
    loadFontCatalog().then(()=>{if(state.fontPicker.open)renderFontPickerList();});
    renderFontPickerTypes();renderFontPickerList();positionFontPicker();
    panel.hidden=false;
    const search=$("#font-picker-search");
    if(search){search.value=state.fontPicker.query;search.focus();}
    window.setTimeout(()=>{document.addEventListener("pointerdown",closeFontPickerOnOutside,true);document.addEventListener("keydown",closeFontPickerOnEscape);},0);
  }
  function closeFontPicker(){
    const panel=$("#font-picker-panel");if(panel)panel.hidden=true;
    state.fontPicker.open=false;
    document.removeEventListener("pointerdown",closeFontPickerOnOutside,true);
    document.removeEventListener("keydown",closeFontPickerOnEscape);
  }
  function closeFontPickerOnOutside(event){
    const panel=$("#font-picker-panel");
    if(panel&&!panel.contains(event.target)&&!(event.target.closest&&event.target.closest("#font-picker-button")))closeFontPicker();
  }
  function closeFontPickerOnEscape(event){if(event.key==="Escape")closeFontPicker();}
  function initFontPicker(){
    const button=$("#font-picker-button");
    if(!button)return;
    button.onclick=(event)=>{event.stopPropagation();if(state.fontPicker.open)closeFontPicker();else openFontPicker();};
    loadFontCatalog();
  }
  function updateProperties() {
    closeFontPicker();
    const objects=activeObjects(),root=$("#properties-content");
    if(!objects.length){$("#properties-title").textContent="Page";$(".selection-dot").style.background="#8a8d7a";root.innerHTML=`<div class="properties-empty">Sélectionnez un élément pour le modifier, ou ajustez les paramètres de la page ci-dessous.</div><div class="page-settings"><div class="field"><label>Largeur (px)</label><input id="page-width" type="number" min="1" max="6000" value="${currentPage()?.width||1080}"></div><div class="field"><label>Hauteur (px)</label><input id="page-height" type="number" min="1" max="6000" value="${currentPage()?.height||1080}"></div><div class="field"><label>Fond</label><input id="page-prop-color" type="color" value="${currentPage()?.background?.startsWith("#")?currentPage().background:"#ffffff"}"></div><div class="field"><label>Format du design</label><select id="page-format"><option value="">Format actuel</option><option value="1080x1080">Carré 1080 × 1080</option><option value="1080x1350">Portrait 4:5 (1080 × 1350)</option><option value="1080x1920">Story 9:16 (1080 × 1920)</option><option value="1920x1080">Paysage 16:9 (1920 × 1080)</option><option value="1200x628">Bannière 1200 × 628</option><option value="794x1123">A4 portrait</option><option value="1123x794">A4 paysage</option></select></div><div class="quick-actions"><button id="resize-design">Redimensionner le design</button><button id="save-template">Enregistrer comme modèle</button></div></div>`;
      $("#page-width").onchange=()=>resizePage(Math.max(1,Math.min(6000,Number($("#page-width").value))),currentPage().height);$("#page-height").onchange=()=>resizePage(currentPage().width,Math.max(1,Math.min(6000,Number($("#page-height").value))));$("#page-prop-color").oninput=(event)=>setBackground(event.target.value);$("#resize-design").onclick=()=>{const value=$("#page-format").value;if(!value){toast("Choisissez un format.",true);return;}const [w,h]=value.split("x").map(Number);resizeDesign(w,h);};$("#save-template").onclick=saveAsTemplate;syncPropertiesSheet(false);return;
    }
    const object=objects[0],isText=["i-text","textbox","text"].includes(object.type),isImage=object.type==="image";
    // Sélection multiple : le panneau montre le cadre englobant
    // (coordonnées de page), pas les coordonnées locales du premier
    // membre, qui sont relatives au centre du groupe. Largeur,
    // hauteur et rotation sont désactivées : elles s'appliqueraient
    // à chaque membre séparément, pas à la sélection ensemble.
    const multi=objects.length>1, box=multi?selectionBox(objects):null;
    const posX=multi?box.left:object.left, posY=multi?box.top:object.top;
    const sizeW=multi?box.width:object.getScaledWidth(), sizeH=multi?box.height:object.getScaledHeight();
    const sizeDisabled=multi?" disabled title=\"Redimensionnez avec les poignées : la sélection se met à l'échelle ensemble.\"":"";
    const angleDisabled=multi?" disabled title=\"Tournez avec la poignée de rotation : la sélection tourne ensemble.\"":"";
    $("#properties-title").textContent=objects.length>1?`${objects.length} éléments`:isText?"Texte":isImage?"Image":"Élément";$(".selection-dot").style.background="#c9a86a";
    let html=`<div class="property-group"><div class="property-title">POSITION & TAILLE</div><div class="field-row"><div class="field"><label>X</label><input data-prop="left" type="number" value="${Math.round(posX)}"></div><div class="field"><label>Y</label><input data-prop="top" type="number" value="${Math.round(posY)}"></div></div><div class="field-row"><div class="field"><label>Largeur</label><input data-prop="width" type="number" value="${Math.round(sizeW)}"${sizeDisabled}></div><div class="field"><label>Hauteur</label><input data-prop="height" type="number" value="${Math.round(sizeH)}"${sizeDisabled}></div></div><div class="field-row"><div class="field"><label>Rotation °</label><input data-prop="angle" type="number" value="${Math.round(object.angle||0)}"${angleDisabled}></div><div class="field"><label>Opacité %</label><input data-prop="opacityPercent" type="number" min="0" max="100" value="${Math.round((object.opacity??1)*100)}"></div></div><div class="quick-actions"><button data-action="duplicate">Dupliquer</button><button data-action="lock">${object.locked?"Déverrouiller":"Verrouiller"}</button><button data-action="delete">Supprimer</button></div><div class="quick-actions"><button data-action="flip-x" title="Retourner horizontalement (H)">Retourner ↔</button><button data-action="flip-y" title="Retourner verticalement (V)">Retourner ↕</button><button data-action="reset-angle" title="Remettre l'angle à 0°">Rotation 0°</button><button data-action="zoom-selection" title="Zoomer sur la sélection">Zoom sélection</button></div></div>`;
    if(isText) html+=`<div class="property-group"><div class="property-title">TYPOGRAPHIE</div><div class="field"><label>Texte</label><textarea data-prop="text" rows="3" style="height:auto;resize:vertical">${escapeHTML(object.text||"")}</textarea></div><div class="field-row" style="margin-top:8px"><div class="field"><label>Police</label><button type="button" id="font-picker-button" class="font-picker-button" style="font-family:'${escapeHTML(object.fontFamily||"Manrope")}',sans-serif"><span>${escapeHTML(object.fontFamily||"Manrope")}</span><span class="font-picker-caret" aria-hidden="true">▾</span></button></div><div class="field"><label>Corps px</label><input data-prop="fontSize" type="number" value="${Math.round(object.fontSize||32)}"></div></div><div class="field-row"><div class="field"><label>Couleur</label><input data-prop="fill" type="color" value="${colorValue(object.fill)}"></div><div class="field"><label>Alignement</label><select data-prop="textAlign"><option ${object.textAlign==="left"?"selected":""}>left</option><option ${object.textAlign==="center"?"selected":""}>center</option><option ${object.textAlign==="right"?"selected":""}>right</option></select></div></div><div class="quick-actions"><button data-action="bold">Gras</button><button data-action="italic">Italique</button><button data-action="underline">Souligné</button></div></div>`;
    else if(isImage&&object.iconName) html+=`<div class="property-group"><div class="property-title">ICÔNE · ${escapeHTML(object.iconName.toUpperCase())}</div><div class="field-row"><div class="field"><label>Couleur</label><input data-prop="fill" type="color" value="${colorValue(object.iconColor||object.fill)}"></div></div><div class="color-swatches" role="group" aria-label="Couleurs prédéfinies">${["#05080B","#FFFFFF","#00B4F0","#c86643","#c9a86a","#365447","#d64545","#7c5cbf"].map((c)=>`<button type="button" class="color-swatch" data-swatch="${c}" style="background:${c}" title="${c}" aria-label="Couleur ${c}"></button>`).join("")}</div><div class="properties-hint">Pastilles : un clic change la couleur sans ouvrir le sélecteur.</div></div>`;
    else if(isImage) html+=`<div class="property-group"><div class="property-title">IMAGE</div><div class="field-row"><div class="field"><label>Luminosité</label><input data-prop="brightness" type="range" min="0" max="2" step=".1" value="${object.brightness??1}"></div><div class="field"><label>Contraste</label><input data-prop="contrast" type="range" min="0" max="2" step=".1" value="${object.contrast??1}"></div></div><div class="field-row"><div class="field"><label>Saturation</label><input data-prop="saturation" type="range" min="0" max="2" step=".1" value="${object.saturation??1}"></div><div class="field"><label>Coins arrondis</label><input data-prop="cornerRadius" type="number" min="0" max="100" value="${object.cornerRadius||0}"></div></div><div class="quick-actions"><button data-action="grayscale">Noir & blanc</button><button data-action="sepia">Sépia</button><button data-action="replace">Remplacer</button><button data-action="crop">Rogner</button></div></div>`;
    if (isImage && state.cropping === object) html += `<div class="property-group crop-active"><div class="property-title">ROGNAGE EN COURS</div><div class="quick-actions"><button data-action="crop-apply">Appliquer</button><button data-action="crop-cancel">Annuler</button></div><div class="properties-hint">Glissez les poignées du cadre pour resserrer la zone visible. Échap annule aussi.</div></div>`;
    else html+=`<div class="property-group"><div class="property-title">APPARENCE</div><div class="field-row"><div class="field"><label>Remplissage</label><input data-prop="fill" type="color" value="${colorValue(object.fill)}"></div><div class="field"><label>Bordure</label><input data-prop="stroke" type="color" value="${colorValue(object.stroke)}"></div></div><div class="field"><label>Épaisseur de bordure</label><input data-prop="strokeWidth" type="number" min="0" max="50" value="${object.strokeWidth||0}"></div></div>`;
    html+=`<div class="property-group"><div class="property-title">ORDRE DES CALQUES</div><div class="quick-actions"><button data-action="front">Tout devant</button><button data-action="forward">Monter</button><button data-action="backward">Descendre</button><button data-action="back">Tout derrière</button></div>${objects.length>1?'<div class="quick-actions"><button data-action="group">Grouper</button></div>':object.type==="group"?'<div class="quick-actions"><button data-action="ungroup">Dégrouper</button></div>':""}</div>`;
    if (objects.length > 1) html += `<div class="property-group"><div class="property-title">ALIGNER & DISTRIBUER</div><div class="property-sub">Sur la page</div><div class="quick-actions"><button data-action="align-page-left">Gauche</button><button data-action="align-page-center">Centre</button><button data-action="align-page-right">Droite</button><button data-action="align-page-top">Haut</button><button data-action="align-page-middle">Milieu</button><button data-action="align-page-bottom">Bas</button></div><div class="property-sub">Entre eux</div><div class="quick-actions"><button data-action="align-left">À gauche</button><button data-action="align-center">Centré</button><button data-action="align-right">À droite</button><button data-action="align-top">En haut</button><button data-action="align-middle">Au milieu</button><button data-action="align-bottom">En bas</button></div><div class="property-sub">Distribuer (espacement égal)</div><div class="quick-actions"><button data-action="distribute-x">Horizontal</button><button data-action="distribute-y">Vertical</button></div></div>`;
    html += `<div class="property-group"><div class="property-title">STYLE</div><div class="quick-actions"><button data-action="copy-style" title="Copier les couleurs et la police (Alt+C)">Copier le style</button><button data-action="paste-style" title="Coller le style copié (Alt+V)" ${state.styleClipboard ? "" : "disabled"}>Coller le style</button></div></div>`;
    root.innerHTML=html;$$("[data-prop]",root).forEach(input=>input.addEventListener("input",()=>updateObject(input,objects)));
    // Pastilles de couleur (icône) : un clic change la couleur sans
    // ouvrir le sélecteur natif, dont le popup se referme dès qu'un
    // évènement pointeur atteint la page.
    $$("[data-swatch]",root).forEach(button=>button.onclick=()=>{const color=button.dataset.swatch;for(const object of objects){if(object.iconName){object.set({fill:color,iconColor:color});recolorIcon(object,color);object.setCoords();}}state.canvas.requestRenderAll();snapshot(true);updateProperties();});
    $$("[data-action]",root).forEach(button=>button.onclick=()=>objectAction(button.dataset.action,objects));
    if(isText)initFontPicker();
    syncPropertiesSheet(true);
  }
  function colorValue(value){return typeof value==="string"&&/^#[0-9a-f]{6}$/i.test(value)?value:"#293f39";}
  function updateObject(input,objects){
    const prop=input.dataset.prop,value=input.type==="number"||input.type==="range"?Number(input.value):input.value;
    // Sélection multiple : X/Y déplacent la sélection d'un bloc
    // (sinon chaque membre sauterait sur la même coordonnée).
    // Le décalage est calculé une fois, avant le déplacement.
    let shift=null;
    if(objects.length>1&&(prop==="left"||prop==="top")){
      const box=selectionBox(objects);
      if(!box)return;
      shift=value-(prop==="left"?box.left:box.top);
    }
    for(const object of objects){
      if(shift!==null){object.set(prop,(object[prop]||0)+shift);}
      else if(prop==="width"){if(object.type==="textbox"){object.set({width:Math.max(20,value)});object.initDimensions();}else object.scaleX=value/(object.width||1);}
      else if(prop==="height"){if(object.type==="textbox"){const current=object.getScaledHeight()||1;const factor=value/current;object.set({fontSize:Math.max(4,(object.fontSize||32)*factor)});object.initDimensions();}else object.scaleY=value/(object.height||1);}
      else if(prop==="opacityPercent"){object.opacity=Math.max(0,Math.min(100,value))/100;}
      else if(prop==="cornerRadius"){object.cornerRadius=value;object.clipPath=value?new fabric.Rect({width:object.width,height:object.height,rx:value,ry:value,originX:"center",originY:"center"}):null;}
      else if(["brightness","contrast","saturation"].includes(prop)){object[prop]=value;window.clearTimeout(state.filterTimer);state.filterTimer=window.setTimeout(()=>{applyImagePreview(object);state.canvas.requestRenderAll();},120);}
      else if(prop==="text"&&(object.type==="i-text"||object.type==="textbox")){object.set("text",value);object.initDimensions();}
      else if(prop==="fill"&&object.iconName){object.set({fill:value,iconColor:value});recolorIcon(object,value);}
      else {object.set(prop,value);if(object.type==="textbox")object.initDimensions();}
      object.setCoords();
    }
    state.canvas.requestRenderAll();snapshot(true);
  }
  // Gras/italique/souligné sur la sélection seulement (façon Canva) :
  // avec une phrase sélectionnée, seul ce passage change ; sans
  // sélection, tout le bloc. Les styles par caractère sont sérialisés
  // par Fabric et repris par l'export.
  function toggleTextStyle(item, prop, on, off) {
    const isText = item && (item.type === "textbox" || item.type === "i-text" || item.type === "text");
    if (isText && item.isEditing && typeof item.setSelectionStyles === "function") {
      const start = item.selectionStart, end = item.selectionEnd;
      if (typeof start === "number" && typeof end === "number" && end > start) {
        const styles = (item.getSelectionStyles && item.getSelectionStyles(start, end)) || [];
        const allOn = styles.length > 0 && styles.every((s) => s && s[prop] === on);
        const value = {};
        value[prop] = allOn ? off : on;
        item.setSelectionStyles(value, start, end);
        return;
      }
    }
    item.set(prop, item[prop] === on ? off : on);
  }
  function objectAction(action,objects) {
    const object=objects[0];
    if(action==="delete"){objects.forEach(item=>state.canvas.remove(item));state.canvas.discardActiveObject();snapshot();}
    else if(action==="duplicate"){objects.forEach(item=>item.clone(copy=>{copy.set({left:item.left+20,top:item.top+20,locked:false});if(item.type==="image"&&typeof item.src==="string"&&item.src)copy.set({src:item.src});state.canvas.add(copy);state.canvas.setActiveObject(copy);snapshot();},["src","cornerRadius","grayscale","sepia","brightness","contrast","saturation","iconName","iconCategory","iconColor","flipX","flipY","cropL","cropT","cropR","cropB"]));}
    else if(action==="group"&&objects.length>1){state.canvas.getActiveObject().toGroup();snapshot();}
    else if(action==="ungroup"&&object.type==="group"){object.toActiveSelection();snapshot();}
    else if(action==="flip-x"){objects.forEach(item=>{item.flipX=!item.flipX;item.setCoords();});}
    else if(action==="flip-y"){objects.forEach(item=>{item.flipY=!item.flipY;item.setCoords();});}
    else if(action==="reset-angle"){objects.forEach(item=>{item.angle=0;item.setCoords();});}
    else if(action==="zoom-selection"){zoomToSelection();return;}
    else if(action==="crop"){enterCropMode(object);return;}
    else if(action==="crop-apply"){exitCropMode(true);return;}
    else if(action==="crop-cancel"){exitCropMode(false);return;}
    else if(action==="copy-style"){copyStyle();return;}
    else if(action==="paste-style"){pasteStyle();return;}
    else if(action.startsWith("align-page-")){alignObjects(action.replace("align-page-",""),"page");return;}
    else if(action==="align-left"||action==="align-center"||action==="align-right"||action==="align-top"||action==="align-middle"||action==="align-bottom"){alignObjects(action.replace("align-",""),"selection");return;}
    else if(action==="distribute-x"){distributeObjects("x");return;}
    else if(action==="distribute-y"){distributeObjects("y");return;}
    else if(action==="lock"){objects.forEach(item=>{item.locked=!item.locked;applyLock(item);});snapshot();}
    else if(action==="front")objects.forEach(item=>state.canvas.bringToFront(item));
    else if(action==="back")objects.forEach(item=>state.canvas.sendToBack(item));
    else if(action==="forward")objects.forEach(item=>state.canvas.bringForward(item));
    else if(action==="backward")objects.forEach(item=>state.canvas.sendBackwards(item));
    else if(action==="bold")objects.forEach(item=>toggleTextStyle(item,"fontWeight","bold","normal"));
    else if(action==="italic")objects.forEach(item=>toggleTextStyle(item,"fontStyle","italic","normal"));
    else if(action==="underline")objects.forEach(item=>toggleTextStyle(item,"underline",true,false));
    else if(action==="grayscale")objects.forEach(item=>{item.grayscale=!item.grayscale;applyImagePreview(item);});
    else if(action==="sepia")objects.forEach(item=>{item.sepia=!item.sepia;applyImagePreview(item);});
    else if(action==="replace"){state.replaceTarget=object;$("#file-input").click();return;}
    state.canvas.requestRenderAll();snapshot();
  }
  function applyLock(object){object.set({lockMovementX:!!object.locked,lockMovementY:!!object.locked,lockScalingX:!!object.locked,lockScalingY:!!object.locked,lockRotation:!!object.locked,hasControls:!object.locked});}
  function renderLayers() {
    const root=$("#layers-section");if(!root||!state.canvas)return;
    const objects=state.canvas.getObjects().filter(object=>!object.isGuide).slice().reverse();
    root.innerHTML=`<div class="property-title">CALQUES <span>${objects.length}</span></div>`+objects.map(object=>`<div class="layer-row${state.canvas.getActiveObject()===object?" selected":""}"><button data-layer="toggle" data-id="${object.__uid|| (object.__uid=crypto.randomUUID())}" title="Afficher/masquer">${object.visible?"◉":"○"}</button><span class="layer-name" data-layer-select="${object.__uid}" title="${escapeHTML(object.iconName?`Icône ${object.iconName}`:(object.text||object.type))}">${escapeHTML(object.iconName?`Icône ${object.iconName}`:(object.text||object.type))}</span><div class="layer-controls"><button data-layer="up" data-id="${object.__uid}" title="Monter">↑</button><button data-layer="down" data-id="${object.__uid}" title="Descendre">↓</button></div></div>`).join("");
    $$("[data-layer-select]",root).forEach(node=>node.onclick=()=>{const object=state.canvas.getObjects().find(item=>item.__uid===node.dataset.layerSelect);if(object){state.canvas.setActiveObject(object);state.canvas.requestRenderAll();updateProperties();renderLayers();}});
    $$("[data-layer]",root).forEach(button=>button.onclick=()=>{const object=state.canvas.getObjects().find(item=>item.__uid===button.dataset.id);if(!object)return;if(button.dataset.layer==="toggle")object.visible=!object.visible;else if(button.dataset.layer==="up")state.canvas.bringForward(object);else state.canvas.sendBackwards(object);state.canvas.requestRenderAll();snapshot();});
  }
  function saveAsTemplate() {
    let document;
    try { storeCurrentPage();document={...state.project,id:`custom-${Date.now()}`,category:"Mes modèles",pages:state.project.pages,name:$("#project-name").value}; }
    catch(error){toast(error.message||"Enregistrement impossible.",true);return;}
    fetch("/api/atelier/templates",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(document)}).then(async response=>{if(!response.ok)throw new Error(await readErrorDetail(response,"Enregistrement refusé."));toast("Modèle ajouté à Mes modèles.");}).catch(error=>toast(error.message,true));
  }
  // Apercu du design : toujours la premiere page (la couverture), nette
  // (720 px de large, JPEG 0,9, qualite baissee si le fichier depasse
  // la limite de 400 Ko de l'API). On attend que la page soit rendue :
  // sans cela, un design ouvert depuis un modele pouvait donner un
  // apercu blanc (images pas encore chargees).
  function downscaleThumbnail(source) {
    if(!source||!source.width)return null;
    const ratio=Math.min(1,720/Math.max(1,source.width));
    const off=document.createElement("canvas");off.width=Math.max(1,Math.round(source.width*ratio));off.height=Math.max(1,Math.round(source.height*ratio));
    off.getContext("2d").drawImage(source,0,0,off.width,off.height);
    const prefix="data:image/jpeg;base64,";
    for(const quality of [0.9,0.75,0.6]){
      const dataUrl=off.toDataURL("image/jpeg",quality);
      if(Math.ceil((dataUrl.length-prefix.length)*3/4)<=380000)return dataUrl;
    }
    return off.toDataURL("image/jpeg",0.6);
  }
  async function waitForCanvasReady() {
    // Chargement d'un modele ou d'un projet en cours (images) : on
    // attend le rendu, 2,5 s maximum, puis on capture quand meme.
    const started=Date.now();
    while(state.restoring&&Date.now()-started<2500)await new Promise((resolve)=>window.setTimeout(resolve,100));
  }
  async function captureThumbnail() {
    // Dernier echec de capture, pour l'afficher au lieu de se taire.
    state.thumbnailError=null;
    try {
      const page=state.project.pages&&state.project.pages[0];
      if(!page||!state.canvas){state.thumbnailError="Aucune page à capturer.";return null;}
      if(state.pageIndex===0){
        await waitForCanvasReady();
        // Les poignees de selection sont dessinees par Fabric sur le
        // canvas inferieur (renderCanvas appelle drawControls sur le
        // meme contexte que les objets) : on coupe l'interactivite le
        // temps de la capture pour ne pas les inclure, sans perdre la
        // selection de l'utilisateur.
        state.canvas.interactive=false;
        state.canvas.renderAll();
        let direct=null;
        try { direct=downscaleThumbnail(state.canvas.lowerCanvasEl); }
        catch { /* Canvas corrompu (image chargee sans CORS) : on passe par le rendu hors ecran. */ }
        state.canvas.interactive=true;
        state.canvas.renderAll();
        if(direct)return direct;
        state.thumbnailError="La capture directe a échoué, passage par le rendu hors écran.";
      }
      // Autre page active (ou canvas direct inutilisable) : on rend la
      // premiere page dans un canvas hors ecran, sans toucher au canvas
      // de l'utilisateur.
      const off=document.createElement("canvas");
      const thumbCanvas=new fabric.StaticCanvas(off,{backgroundColor:page.background||"#ffffff",renderOnAddRemove:false});
      thumbCanvas.setDimensions({width:page.width||1080,height:page.height||1080});
      // Les vieux projets peuvent avoir des images sans crossOrigin :
      // on les recharge en anonyme pour ne pas corrompre le canvas.
      const data=(page.objects||[]).map((obj)=>obj&&obj.type==="image"&&!obj.crossOrigin?{...obj,crossOrigin:"anonymous"}:obj);
      const objects=await new Promise((resolve)=>{fabric.util.enlivenObjects(data,(enlivened)=>resolve(enlivened),null);});
      for(const object of objects){
        if(object.type==="image"){applyImagePreview(object);normalizeCrop(object);}
        thumbCanvas.add(object);
      }
      thumbCanvas.renderAll();
      const result=downscaleThumbnail(thumbCanvas.lowerCanvasEl);
      thumbCanvas.dispose();
      if(!result)state.thumbnailError="Le rendu hors écran est vide.";
      return result;
    } catch(error){ state.thumbnailError=error&&error.message?error.message:String(error); return null; }
  }
  async function saveProject() {
    if(state.saving)return;
    state.saving=true;
    const saveButton=$("#save-project");
    saveButton.classList.add("saving");saveButton.disabled=true;
    $("#save-status").textContent="Enregistrement…";
    try {
      storeCurrentPage();state.project.name=$("#project-name").value.trim()||"Design sans titre";
      const thumb=await captureThumbnail();
      const payload={...state.project,thumbnailDataUrl:thumb};
      const body=JSON.stringify(payload);
      if(body.length>4400000)throw new Error("Le design est trop lourd pour être enregistré. Retirez ou réduisez des images, puis réessayez.");
      const response=await fetch("/api/atelier/projects",{method:"POST",headers:{"Content-Type":"application/json"},body});
      if(!response.ok)throw new Error(await readErrorDetail(response,"Enregistrement impossible.","Le design est trop lourd pour être enregistré. Retirez ou réduisez des images, puis réessayez."));
      const result=await response.json();
      state.project=result;state.saved=true;$("#save-status").textContent="Enregistré";if(!new URL(location.href).searchParams.has("project"))history.replaceState(null,"",`/tools/portfolio-pdf?project=${encodeURIComponent(result.id)}`);
      if(!thumb){
        // L'enregistrement a réussi mais l'aperçu n'a pas pu être
        // régénéré : on le dit (une fois par série d'échecs, pour ne pas
        // spammer à chaque enregistrement automatique), au lieu de
        // laisser une vieille image en place sans rien dire.
        console.warn("Aperçu non généré :",state.thumbnailError||"raison inconnue");
        if(!state.thumbnailWarned){state.thumbnailWarned=true;toast("Projet enregistré. L’aperçu n’a pas pu être mis à jour.");}
        else toast("Projet enregistré.");
      } else {state.thumbnailWarned=false;toast("Projet enregistré.");}
      if(state.activeTab==="designs")loadDesigns();
    }
    catch(error){$("#save-status").textContent="Erreur d’enregistrement";toast(error instanceof TypeError?"L’enregistrement a été interrompu (connexion coupée). Réessayez.":(error.message||"Enregistrement impossible."),true);}
    finally{state.saving=false;saveButton.classList.remove("saving");saveButton.disabled=false;}
  }
  // Export JPG/PNG instantané, dans le navigateur : la page affichée
  // est rendue hors écran en haute résolution au lieu d'attendre le
  // rendu serveur (réveil de la fonction, téléchargement des photos
  // et des polices). Le rendu direct du canvas de l'utilisateur ne
  // conviendrait pas : toDataURL conserve le zoom et le déplacement
  // courants, donc une page zoomée sortirait rognée. Le PDF reste
  // côté serveur (vectoriel, multi-pages). Le serveur JPG ne rendait
  // que la première page ; ici c'est la page affichée qui sort.
  async function exportRasterLocal(format) {
    storeCurrentPage();
    const page = currentPage();
    if (!page) throw new Error("Aucune page à exporter.");
    const pageWidth = page.width || 1080, pageHeight = page.height || 1080;
    let multiplier = 3;
    while (multiplier > 1 && pageWidth * pageHeight * multiplier * multiplier > 80000000) multiplier--;
    const background = format === "jpg" && (!page.background || page.background === "transparent") ? "#ffffff" : (page.background || "#ffffff");
    const off = document.createElement("canvas");
    const renderCanvas = new fabric.StaticCanvas(off, {backgroundColor: background, renderOnAddRemove: false});
    renderCanvas.setDimensions({width: pageWidth, height: pageHeight});
    try {
      const data = (page.objects || []).map((obj) => obj && obj.type === "image" && !obj.crossOrigin ? {...obj, crossOrigin: "anonymous"} : obj);
      const objects = await new Promise((resolve) => { fabric.util.enlivenObjects(data, (enlivened) => resolve(enlivened), null); });
      for (const object of objects) {
        if (object.type === "image") { applyImagePreview(object); normalizeCrop(object); }
        renderCanvas.add(object);
      }
      renderCanvas.renderAll();
      const dataUrl = renderCanvas.toDataURL({format: format === "jpg" ? "jpeg" : "png", quality: 0.95, multiplier});
      const totalPages = (state.project.pages || []).length;
      const baseName = (state.project.name || "design").normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-zA-Z0-9_-]+/g, "-");
      const suffix = totalPages > 1 ? `-page-${state.pageIndex + 1}` : "";
      const link = document.createElement("a");
      link.href = dataUrl;
      link.download = `${baseName}${suffix}.${format}`;
      link.click();
    } finally {
      renderCanvas.dispose();
    }
  }
  async function exportProject(format) {
    if(state.exporting)return;
    $("#export-menu").classList.remove("open");
    if(format==="jpg"||format==="jpeg"||format==="png"){
      state.exporting=true;
      const button=$("#export-button");button.disabled=true;button.textContent="Export en cours…";
      toast("Export en cours, merci de patienter…");
      try {
        await exportRasterLocal(format);
        toast(`${format.toUpperCase()} prêt à télécharger.`);
      }
      catch(error){toast(exportErrorMessage(error),true);}
      finally{state.exporting=false;button.disabled=false;button.innerHTML="Exporter <span>⌄</span>";}
      return;
    }
    // PDF (haute qualité, équilibré ou léger) : sur un design
    // multi-pages, on propose d'abord le choix des pages, comme
    // Canva. Une seule page = export direct.
    storeCurrentPage();
    const pageCount=(state.project.pages||[]).length;
    if(pageCount>1){
      const selected=await chooseExportPages(pageCount);
      if(!selected)return; // annulé
      runPdfExport(format,selected.length===pageCount?null:selected);
    } else {
      runPdfExport(format,null);
    }
  }
  // Boîte de choix des pages à télécharger. Retourne la liste des
  // indices cochés (0-based, ordre du design), ou null si annulé.
  function chooseExportPages(pageCount) {
    return new Promise(resolve=>{
      const overlay=document.createElement("div");
      overlay.className="export-pages-overlay";
      const boxes=Array.from({length:pageCount},(_,i)=>`<label class="export-pages-item"><input type="checkbox" data-page="${i}" checked><span>Page ${i+1}</span></label>`).join("");
      overlay.innerHTML=`<div class="export-pages-dialog" role="dialog" aria-label="Pages à télécharger">
        <h3>Pages à télécharger</h3>
        <label class="export-pages-all"><input type="checkbox" id="export-pages-all" checked><span>Toutes les pages (${pageCount})</span></label>
        <div class="export-pages-grid">${boxes}</div>
        <div class="export-pages-actions">
          <button type="button" class="export-pages-cancel">Annuler</button>
          <button type="button" class="export-pages-confirm">Télécharger</button>
        </div>
      </div>`;
      (document.querySelector(".atelier-scope")||document.body).appendChild(overlay);
      const allBox=overlay.querySelector("#export-pages-all");
      const pageBoxes=[...overlay.querySelectorAll("[data-page]")];
      const confirmButton=overlay.querySelector(".export-pages-confirm");
      const sync=()=>{
        const checked=pageBoxes.filter(box=>box.checked);
        allBox.checked=checked.length===pageCount;
        allBox.indeterminate=checked.length>0&&checked.length<pageCount;
        confirmButton.disabled=checked.length===0;
        confirmButton.textContent=checked.length===pageCount?"Télécharger":`Télécharger (${checked.length} page${checked.length>1?"s":""})`;
      };
      allBox.onchange=()=>{pageBoxes.forEach(box=>box.checked=allBox.checked);sync();};
      pageBoxes.forEach(box=>box.onchange=sync);
      const close=value=>{overlay.remove();resolve(value);};
      overlay.querySelector(".export-pages-cancel").onclick=()=>close(null);
      overlay.onclick=event=>{if(event.target===overlay)close(null);};
      confirmButton.onclick=()=>close(pageBoxes.filter(box=>box.checked).map(box=>Number(box.dataset.page)));
      sync();
    });
  }
  async function runPdfExport(format,selectedPages) {
    if(state.exporting)return;
    state.exporting=true;
    const button=$("#export-button");button.disabled=true;button.textContent="Export en cours…";
    toast("Export en cours, merci de patienter…");
    try {
      storeCurrentPage();
      const payload=selectedPages?{...state.project,exportPages:selectedPages}:state.project;
      const body=JSON.stringify(payload);
      if(body.length>4400000)throw new Error("Le design est trop lourd pour être exporté. Retirez ou réduisez des images, puis réessayez.");
      const response=await fetch(`/api/atelier/export/${format}`,{method:"POST",headers:{"Content-Type":"application/json"},body});
      if(!response.ok)throw new Error(await readErrorDetail(response,"L’export a échoué.","Le design est trop lourd pour être exporté. Retirez ou réduisez des images, puis réessayez."));
      const blob=await response.blob();const url=URL.createObjectURL(blob);const link=document.createElement("a");link.href=url;link.download=`${(state.project.name||"design").normalize("NFD").replace(/[\u0300-\u036f]/g,"").replace(/[^a-zA-Z0-9_-]+/g,"-")}.pdf`;link.click();URL.revokeObjectURL(url);toast("PDF prêt à télécharger.");
    }
    catch(error){toast(exportErrorMessage(error),true);}
    finally{state.exporting=false;button.disabled=false;button.innerHTML="Exporter <span>⌄</span>";$("#export-menu").classList.remove("open");}
  }
  function historyMove(direction) {
    const index=state.historyIndex+direction;if(index<0||index>=state.history.length)return;
    state.historyIndex=index;state.restoring=true;const entry=JSON.parse(state.history[index]);
    // Anciennes entrées = une page seule ; nouvelles = tout le projet.
    const pages=entry.pages||[entry];
    const pageIndex=Math.min(entry.pageIndex||0,pages.length-1);
    state.project.pages=pages;state.pageIndex=pageIndex;
    const page=state.project.pages[pageIndex];
    state.canvas.setDimensions({width:page.width,height:page.height});
    state.canvas.backgroundColor=page.background||"#ffffff";
    state.canvas.loadFromJSON({objects:page.objects,background:page.background},()=>{
      for (const object of state.canvas.getObjects()) { applyLock(object); if (object.type==="image") { applyImagePreview(object); normalizeCrop(object); } }
      state.restoring=false;state.canvas.renderAll();fitCanvas();renderPageList();updateDimensions();updateProperties();renderLayers();markDirty();
    });
  }
  function keyboard(event) {
    const key=event.key.toLowerCase(),mod=event.ctrlKey||event.metaKey,editing=["INPUT","TEXTAREA","SELECT"].includes(document.activeElement.tagName);
    if(event.key==="Shift")state.shiftDown=true;
    if(event.key==="Escape"&&state.cropping){event.preventDefault();exitCropMode(false);return;}
    if(mod&&key==="s"){event.preventDefault();saveProject();return;}
    if(mod&&key==="z"){event.preventDefault();historyMove(event.shiftKey?1:-1);return;}
    if(mod&&(key==="y"||event.shiftKey&&key==="z")){event.preventDefault();historyMove(1);return;}
    if(mod&&key==="d"&&!editing){event.preventDefault();objectAction("duplicate",activeObjects());return;}
    if(event.altKey&&key==="c"&&!editing&&activeObjects().length){event.preventDefault();copyStyle();return;}
    if(event.altKey&&key==="v"&&!editing){event.preventDefault();pasteStyle();return;}
    if(mod&&key==="c"&&!editing&&activeObjects().length){event.preventDefault();state.clipboard=activeObjects().map(item=>serializeObject(item));return;}
    if(mod&&key==="v"&&!editing&&state.clipboard){event.preventDefault();fabric.util.enlivenObjects(state.clipboard,items=>{items.forEach(item=>addObject(item));});return;}
    if(editing||!state.canvas)return;
    if((event.key==="Delete"||event.key==="Backspace")&&activeObjects().length){event.preventDefault();objectAction("delete",activeObjects());}
    else if(["ArrowLeft","ArrowRight","ArrowUp","ArrowDown"].includes(event.key)&&activeObjects().length){event.preventDefault();const step=event.shiftKey?10:1;for(const object of activeObjects()){if(event.key==="ArrowLeft")object.left-=step;if(event.key==="ArrowRight")object.left+=step;if(event.key==="ArrowUp")object.top-=step;if(event.key==="ArrowDown")object.top+=step;object.setCoords();}state.canvas.requestRenderAll();snapshot();}
    else if(key==="h"&&activeObjects().length){objectAction("flip-x",activeObjects());}
    else if(key==="v"&&activeObjects().length){objectAction("flip-y",activeObjects());}
    else if(event.code==="Space"){state.spaceDown=true;$("#canvas-viewport").style.cursor="grab";}
  }
  // Mobile (Canva) : les panneaux sont des feuilles du bas. Sur bureau,
  // openPanel/closePanel gardent le comportement historique (le panneau
  // se replie dans la grille).
  function isMobile() { return window.innerWidth <= 600; }
  // Vrai quand le panneau flotte au-dessus du canvas (feuille du bas sur
  // mobile, panneau lateral sur tablette) : c'est alors que le canvas
  // doit se re-ajuster quand le panneau s'ouvre ou se ferme.
  function panelIsOverlay() {
    const panel = $("#left-panel");
    return !!panel && getComputedStyle(panel).position === "absolute";
  }
  function openPanel() {
    const panel = $("#left-panel"); if (!panel) return;
    panel.classList.remove("closed");
    panel.closest(".editor-layout").classList.remove("panel-closed");
    if (isMobile()) {
      // Une seule feuille a la fois : ouvrir les outils referme les proprietes.
      const props = document.querySelector(".properties-panel");
      if (props) props.classList.remove("sheet-open");
    }
    if (panelIsOverlay()) fitCanvas();
  }
  function closePanel() {
    const panel = $("#left-panel"); if (!panel) return;
    panel.classList.add("closed");
    panel.closest(".editor-layout").classList.add("panel-closed");
    if (panelIsOverlay()) fitCanvas();
  }
  function syncPropertiesSheet(hasSelection) {
    if (!isMobile()) return;
    const panel = document.querySelector(".properties-panel"); if (!panel) return;
    const wasOpen = panel.classList.contains("sheet-open");
    panel.classList.toggle("sheet-open", hasSelection);
    if (hasSelection) {
      // Canva : l'ouverture des proprietes referme le panneau d'outils.
      const left = $("#left-panel");
      if (left && !left.classList.contains("closed")) {
        left.classList.add("closed");
        left.closest(".editor-layout").classList.add("panel-closed");
      }
    }
    if (wasOpen !== hasSelection) fitCanvas();
  }
  function closePropertiesSheet() {
    const panel = document.querySelector(".properties-panel"); if (!panel) return;
    panel.classList.remove("sheet-open");
    if (isMobile()) fitCanvas();
  }
  // Glisser la poignee vers le bas ferme la feuille (Canva).
  function sheetDragToClose(handle, onClose) {
    if (!handle) return;
    const panel = handle.parentElement;
    let startY = null, dy = 0;
    handle.addEventListener("pointerdown", (event) => {
      startY = event.clientY; dy = 0;
      panel.style.transition = "none";
      handle.setPointerCapture(event.pointerId);
    });
    handle.addEventListener("pointermove", (event) => {
      if (startY === null) return;
      dy = Math.max(0, event.clientY - startY);
      panel.style.transform = `translateY(${dy}px)`;
    });
    const end = () => {
      if (startY === null) return;
      panel.style.transform = "";
      panel.style.transition = "";
      const shouldClose = dy > 80;
      startY = null; dy = 0;
      if (shouldClose) onClose();
    };
    handle.addEventListener("pointerup", end);
    handle.addEventListener("pointercancel", end);
  }
  // Pincement a deux doigts pour zoomer, deux doigts pour deplacer
  // (Canva mobile). Les evenements sont captes en phase de capture
  // pour prendre le geste avant Fabric.
  function wirePinchZoom() {
    const viewportEl = $("#canvas-viewport");
    if (!viewportEl) return;
    let pinch = null;
    viewportEl.addEventListener("pointerdown", (event) => {
      if (event.pointerType !== "touch") return;
      if (!pinch) pinch = { pointers: new Map() };
      pinch.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (pinch.pointers.size === 2) {
        const [a, b] = [...pinch.pointers.values()];
        pinch.startDist = Math.hypot(a.x - b.x, a.y - b.y);
        pinch.startZoom = state.zoom;
        pinch.startScroll = { left: viewportEl.scrollLeft, top: viewportEl.scrollTop };
        pinch.startMid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      }
    }, true);
    viewportEl.addEventListener("pointermove", (event) => {
      if (!pinch || !pinch.pointers.has(event.pointerId)) return;
      pinch.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (pinch.pointers.size === 2 && pinch.startDist) {
        event.preventDefault(); event.stopPropagation();
        const [a, b] = [...pinch.pointers.values()];
        const dist = Math.hypot(a.x - b.x, a.y - b.y);
        setZoom(pinch.startZoom * (dist / pinch.startDist));
        const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
        viewportEl.scrollLeft = pinch.startScroll.left - (mid.x - pinch.startMid.x);
        viewportEl.scrollTop = pinch.startScroll.top - (mid.y - pinch.startMid.y);
      }
    }, true);
    const endPinch = (event) => {
      if (!pinch) return;
      pinch.pointers.delete(event.pointerId);
      if (pinch.pointers.size < 2) pinch.startDist = 0;
      if (pinch.pointers.size === 0) pinch = null;
    };
    viewportEl.addEventListener("pointerup", endPinch, true);
    viewportEl.addEventListener("pointercancel", endPinch, true);
  }
  function init() {
    if(state.initialized)return;state.initialized=true;
    if(typeof fabric==="undefined"){toast("Fabric.js n’a pas pu être chargé.",true);return;}
    $$(".tool-tab[data-tab]").forEach(button=>button.onclick=()=>{
      const panel=$("#left-panel");
      const wasActive=button.dataset.tab===state.activeTab;
      const wasOpen=panel && !panel.classList.contains("closed");
      // Bascule : l'onglet actif referme le panneau ; tout autre clic
      // (ou un panneau ferme) le rouvre sur l'onglet choisi. Sur bureau,
      // openPanel n'etait appele que sur mobile et tablette : apres le X,
      // setPanel seul ne retirait jamais les classes closed / panel-closed
      // et le panneau restait masque.
      if (wasActive && wasOpen) { closePanel(); return; }
      setPanel(button.dataset.tab);
      openPanel();
      if (isMobile()) button.scrollIntoView({ behavior: "smooth", inline: "nearest", block: "nearest" });
    });
    $("#panel-close").onclick=()=>{const panel=$("#left-panel");const closed=panel.classList.toggle("closed");panel.closest(".editor-layout").classList.toggle("panel-closed",closed);if(panelIsOverlay())fitCanvas();};
    $("#properties-close").onclick=closePropertiesSheet;
    sheetDragToClose($("#panel-handle"), closePanel);
    sheetDragToClose($("#properties-handle"), closePropertiesSheet);
    wirePinchZoom();
    createFontPickerPanel();loadFontCatalog();
    // Mobile : le canvas se re-ajuste quand la hauteur d'une feuille
    // change (son contenu se charge en differe, par exemple les
    // modeles) — sinon le canvas reste en partie sous la feuille. La
    // coquille est observee aussi : sa hauteur (100dvh) peut se
    // stabiliser apres le premier rendu, ce qui change la zone visible
    // sans que les feuilles bougent. Boite de bordure : le rembourrage
    // pose par fitCanvas ne doit pas declencher de boucle.
    if (window.ResizeObserver) {
      const sheetObserver = new ResizeObserver(() => { if (isMobile()) fitCanvas(); });
      const leftPanel = $("#left-panel");
      const propsPanel = document.querySelector(".properties-panel");
      const shell = document.querySelector(".editor-shell");
      if (leftPanel) sheetObserver.observe(leftPanel, { box: "border-box" });
      if (propsPanel) sheetObserver.observe(propsPanel, { box: "border-box" });
      if (shell) sheetObserver.observe(shell, { box: "border-box" });
    }
    $("#save-project").onclick=saveProject;$("#project-name").oninput=markDirty;$("#undo").onclick=()=>historyMove(-1);$("#redo").onclick=()=>historyMove(1);
    $("#zoom-in").onclick=()=>setZoom(state.zoom*1.12);$("#zoom-out").onclick=()=>setZoom(state.zoom/1.12);$("#zoom-fit").onclick=fitCanvas;
    const zoomSlider=$("#zoom-slider");if(zoomSlider)zoomSlider.oninput=(event)=>setZoom(Number(event.target.value)/100);
    const zoomOutBottom=$("#zoom-out-bottom");if(zoomOutBottom)zoomOutBottom.onclick=()=>setZoom(state.zoom/1.12);
    const zoomInBottom=$("#zoom-in-bottom");if(zoomInBottom)zoomInBottom.onclick=()=>setZoom(state.zoom*1.12);
    const zoomFitBottom=$("#zoom-fit-bottom");if(zoomFitBottom)zoomFitBottom.onclick=fitCanvas;
    $("#export-button").onclick=()=>$("#export-menu").classList.toggle("open");$$("[data-format]").forEach(button=>button.onclick=()=>exportProject(button.dataset.format));
    $("#add-page").onclick=()=>addPage(false);$("#add-page-bar").onclick=()=>addPage(false);$("#prev-page").onclick=()=>changePage(-1);$("#next-page").onclick=()=>changePage(1);
    $("#duplicate-page").onclick=()=>addPage(true);$("#rename-page").onclick=renamePage;$("#delete-page").onclick=deletePage;$("#move-page-left").onclick=()=>movePage(-1);$("#move-page-right").onclick=()=>movePage(1);
    $("#grid-toggle").onclick=()=>{state.grid=!state.grid;$("#grid-overlay").classList.toggle("visible",state.grid);};$("#safe-toggle").onclick=()=>{state.safe=!state.safe;$("#safe-margin").classList.toggle("visible",state.safe);};
    $("#rules-toggle").onclick=()=>setRulersVisible(!state.rulersVisible);
    $("#clear-guides").onclick=clearGuides;
    // Repères : déplacement d'un repère existant (capture, avant Fabric),
    // curseur au survol, double-clic pour supprimer, redessin au défilement.
    const viewportEl = $("#canvas-viewport");
    viewportEl.addEventListener("pointerdown", guidePointerDown, true);
    viewportEl.addEventListener("pointermove", guidePointerMove);
    viewportEl.addEventListener("dblclick", guideDoubleClick, true);
    let rulerScrollQueued = false;
    viewportEl.addEventListener("scroll", () => { if (!rulerScrollQueued && state.rulersVisible) { rulerScrollQueued = true; window.requestAnimationFrame(() => { rulerScrollQueued = false; drawRulers(); }); } }, { passive: true });
    $("#file-input").onchange=(event)=>{if(state.replaceTarget&&event.target.files[0]){const file=event.target.files[0];uploadFile(file).then((url)=>{addToLibrary(file,url);loadCanvasImage(url,image=>{const old=state.replaceTarget;image.set({left:old.left,top:old.top,scaleX:old.getScaledWidth()/image.width,scaleY:old.getScaledHeight()/image.height,angle:old.angle,opacity:old.opacity,cornerRadius:old.cornerRadius,brightness:old.brightness,contrast:old.contrast,saturation:old.saturation,grayscale:old.grayscale,sepia:old.sepia,src:url,_positionExplicit:true});applyImagePreview(image);state.canvas.remove(old);addObject(image);state.replaceTarget=null;});}).catch(error=>toast(error.message,true));}else uploadFiles(event.target.files);event.target.value="";};
    document.addEventListener("keydown",keyboard);document.addEventListener("keyup",(event)=>{if(event.code==="Space"){state.spaceDown=false;$("#canvas-viewport").style.cursor="";}if(event.key==="Shift")state.shiftDown=false;});
    let panStart=null;$("#canvas-viewport").addEventListener("pointerdown",event=>{if(state.spaceDown){panStart={x:event.clientX,y:event.clientY,left:event.currentTarget.scrollLeft,top:event.currentTarget.scrollTop};event.currentTarget.setPointerCapture(event.pointerId);event.currentTarget.style.cursor="grabbing";}});
    $("#canvas-viewport").addEventListener("pointermove",event=>{if(panStart){event.currentTarget.scrollLeft=panStart.left-(event.clientX-panStart.x);event.currentTarget.scrollTop=panStart.top-(event.clientY-panStart.y);}});
    $("#canvas-viewport").addEventListener("pointerup",()=>{panStart=null;$("#canvas-viewport").style.cursor="";});
    $("#canvas-viewport").addEventListener("wheel",event=>{if(event.ctrlKey){event.preventDefault();setZoom(state.zoom*(event.deltaY<0?1.06:.94));}},{passive:false});
    $("#canvas-viewport").addEventListener("dragover",event=>event.preventDefault());
    $("#canvas-viewport").addEventListener("drop",event=>{event.preventDefault();if(event.dataTransfer.files.length)uploadFiles(event.dataTransfer.files);});
    window.addEventListener("resize",()=>{if(state.zoom<1)fitCanvas();});
    window.addEventListener("beforeunload",event=>{if(!state.saved){event.preventDefault();event.returnValue="";}});
    state.autoSave=window.setInterval(()=>{if(state.saved)return;if(Date.now()-state.lastActivity<2000)return;const active=state.canvas&&state.canvas.getActiveObject();if(active&&active.isEditing)return;saveProject();},30000);
    const config=window.EDITOR_CONFIG||{};
    if(config.projectId)loadProject(config.projectId);else if(config.templateId)openTemplate(config.templateId);else{const clampNewSize=(value,fallback)=>{const n=Math.round(Number(value));return Number.isFinite(n)&&n>=1&&n<=6000?n:fallback;};const newBg=/^#[0-9a-fA-F]{6}$/.test(config.newBackground||"")?config.newBackground:"#ffffff";if(typeof config.newName==="string"&&config.newName.trim()){state.project.name=config.newName.trim().slice(0,120);$("#project-name").value=state.project.name;}state.project.pages=[{width:clampNewSize(config.newWidth,1080),height:clampNewSize(config.newHeight,1080),background:newBg,objects:[]}];resetHistory();setPage(state.project.pages[0]);}
    setPanel("templates");
    // Mobile (Canva) : l'editeur s'ouvre sur le canvas seul, la feuille
    // des modeles fermee ; l'utilisateur l'ouvre en touchant un onglet.
    if (isMobile()) closePanel();
  }
  // Echec d'ouverture : un deuxieme essai apres 1 s, puis un etat
  // d'erreur persistant dans l'espace de travail avec un bouton
  // Reessayer. Le design en cours n'est jamais remplace par une
  // page vierge silencieuse.
  function showLoadError(message, retry) {
    hideLoadError();
    const workspace = $("#workspace");
    if (!workspace) return;
    const box = document.createElement("div");
    box.className = "atelier-load-error";
    box.id = "atelier-load-error";
    box.innerHTML = `<div class="atelier-load-error-card"><h3>Impossible d’ouvrir ce design</h3><p>${escapeHTML(message)}</p><button type="button">Réessayer</button></div>`;
    box.querySelector("button").onclick = retry;
    workspace.appendChild(box);
  }
  function hideLoadError() {
    const box = $("#atelier-load-error");
    if (box) box.remove();
  }
  async function loadProject(id, attempt = 1) {
    hideLoadError();
    try {
      const response = await fetch(`/api/atelier/projects/${encodeURIComponent(id)}`);
      if (!response.ok) {
        const result = await response.json().catch(() => ({}));
        throw new Error(result.detail || "Projet introuvable.");
      }
      state.project = await response.json();
      state.project.pages = state.project.pages || [state.project];
      resetHistory();
      $("#project-name").value = state.project.name || "Design sans titre";
      state.saved = true; $("#save-status").textContent = "Enregistré";
      setPage(state.project.pages[0], 0);
    } catch (error) {
      if (attempt < 2) {
        await new Promise((resolve) => window.setTimeout(resolve, 1000));
        return loadProject(id, attempt + 1);
      }
      toast(error.message, true);
      showLoadError(error.message, () => loadProject(id));
    }
  }
  window.AtelierEditor={init,openSizePresets,destroy(){closePageMenu();if(state.autoSave)window.clearInterval(state.autoSave);if(state.canvas)state.canvas.dispose();state.initialized=false;}};
  if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",init);
})();
