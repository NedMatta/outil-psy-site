/* Outil Psy - V2.7 : recherche patient + carte interactive + favoris et notes privées
   Donnees : data/psychologists.json (genere par src/make_site_data.py)
   Geocodage du code postal : Geoplateforme (data.geopf.fr/geocodage)
   Carte : Leaflet + fond OpenStreetMap
   Favoris et notes : localStorage uniquement (aucun serveur, aucun compte, aucune collecte) */

const GEO_URL = "https://data.geopf.fr/geocodage/search";
const CLE_FAVORIS = "outil-psy-favoris";
const CLE_RECHERCHE = "outil-psy-recherche";

let PSY = [];
let RESULTATS = [];
let POS = null;          // { lat, lon, commune } du code postal recherche
let VUE = "liste";        // "liste" ou "carte"
let ECRAN = "recherche";  // "recherche" ou "favoris" (V2.7)
let carteLeaf = null;     // objet carte Leaflet
let groupeMarqueurs = null; // couche qui contient les marqueurs psy
let minuteurNote = null;   // anti-rebond pour la sauvegarde de la note

/* --- couche de stockage locale (construite une seule fois, V2.7) ---
   localStorage = tiroirs a etiquettes du navigateur. Chaque tiroir (cle)
   contient une chaine JSON. Garde-fous : une lecture corrompue ou une
   ecriture impossible (navigation privee, stockage plein) ne casse jamais
   le site, on repart sur la valeur par defaut. */

function lireStocke(cle, defaut) {
  try {
    const brut = localStorage.getItem(cle);
    if (brut === null) return defaut;
    return JSON.parse(brut);
  } catch (e) {
    return defaut;
  }
}

function ecrireStocke(cle, valeur) {
  try {
    localStorage.setItem(cle, JSON.stringify(valeur));
    return true;
  } catch (e) {
    return false;
  }
}

/* Tiroir 1 : favoris.
   { "12345678": { nom, note, date } } - le nom est stocke pour pouvoir
   afficher une fiche meme si le psychologue a disparu des donnees. */
let FAVORIS = lireStocke(CLE_FAVORIS, {});

/* --- utilitaires --- */

function normaliser(t) {
  return (t || "").toLowerCase()
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}

function distanceKm(lat1, lon1, lat2, lon2) {
  const R = 6371;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLon = (lon2 - lon1) * Math.PI / 180;
  const a = Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
    Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function esc(t) {
  const d = document.createElement("div");
  d.textContent = t == null ? "" : t;
  return d.innerHTML;
}

/* --- geocodage du code postal --- */

async function geocoder(cp) {
  const url = `${GEO_URL}?q=${encodeURIComponent(cp)}&type=municipality&limit=1`;
  const reponse = await fetch(url);
  if (!reponse.ok) throw new Error("Geocodage indisponible");
  const data = await reponse.json();
  const f = data.features && data.features[0];
  if (!f) return null;
  return {
    lat: f.geometry.coordinates[1],
    lon: f.geometry.coordinates[0],
    commune: f.properties.name || ""
  };
}

/* --- filtre "Pour qui ?" ---
   La colonne public est du texte libre ameli. On cherche les mots-cles :
   - "adultes" : le public contient "adulte" (exclut les psy enfants uniquement)
   - "enfants" : le public contient "enfant" ou "adolescent"
   Si de nouvelles valeurs apparaissent dans les donnees, ajouter les mots-cles ici. */

function acceptePublic(p, filtre) {
  const pub = normaliser(p.public);
  if (filtre === "adultes") return pub.includes("adulte");
  if (filtre === "enfants") return pub.includes("enfant") || pub.includes("adolescent");
  return true;
}

/* --- recherche --- */

async function chercher() {
  const statut = document.getElementById("statut");
  const bouton = document.getElementById("chercher");
  const cp = document.getElementById("cp").value.trim();
  const rayon = parseFloat(document.getElementById("rayon").value);
  const public_ = document.getElementById("public").value;
  const langue = document.getElementById("langue").value;
  const nomBrut = document.getElementById("nom").value.trim();
  const nom = normaliser(nomBrut);
  const teleco = document.getElementById("teleco").checked;

  if (!/^\d{5}$/.test(cp)) {
    statut.innerHTML = '<span class="err">Saisis un code postal a 5 chiffres.</span>';
    return;
  }

  bouton.disabled = true;
  statut.textContent = "Recherche en cours...";

  try {
    const pos = await geocoder(cp);
    if (!pos) {
      statut.innerHTML = '<span class="err">Code postal inconnu.</span>';
      return;
    }
    POS = pos;

    RESULTATS = PSY
      .filter(p => (p.lat != null && p.lon != null) ||
                   (p.second_lat != null && p.second_lon != null))
      .filter(p => !teleco || p.teleconsultation)
      .filter(p => !langue || p.languages.includes(langue))
      .filter(p => acceptePublic(p, public_))
      .filter(p => !nom ||
        normaliser(p.lastname).includes(nom) ||
        normaliser(p.firstname).includes(nom))
      .map(p => {
        const lieux = [];
        if (p.lat != null && p.lon != null) {
          lieux.push({ d: distanceKm(pos.lat, pos.lon, p.lat, p.lon), second: false });
        }
        if (p.second_lat != null && p.second_lon != null) {
          lieux.push({ d: distanceKm(pos.lat, pos.lon, p.second_lat, p.second_lon), second: true });
        }
        lieux.sort((a, b) => a.d - b.d);
        return { ...p, d: lieux[0].d, lieuProche: lieux[0].second };
      })
      .filter(p => p.d <= rayon)
      .sort((a, b) => (a.visible === b.visible) ? a.d - b.d : (a.visible ? -1 : 1));

    // V2.7 : memorisation de la derniere recherche (tiroir 2).
    ecrireStocke(CLE_RECHERCHE, {
      cp: cp, rayon: rayon, public: public_, langue: langue,
      nom: nomBrut, teleco: teleco
    });

    const libellePublic = document.getElementById("public")
      .selectedOptions[0].textContent.toLowerCase();
    const filtresTxt = [
      `commune de ${pos.commune}`,
      `rayon ${rayon} km`,
      teleco ? "seances a distance" : null,
      langue ? `langue : ${langue}` : null,
      public_ !== "tous" ? `public : ${libellePublic}` : null,
      nom ? `nom : ${nom}` : null
    ].filter(Boolean).join(", ");

    statut.textContent = `${RESULTATS.length} psychologue(s) trouve(s) - ${filtresTxt}`;
    afficher();
  } catch (e) {
    statut.innerHTML = `<span class="err">Erreur : ${esc(e.message)}</span>`;
  } finally {
    bouton.disabled = false;
  }
}

/* --- favoris (V2.7) --- */

function nbFavoris() {
  return Object.keys(FAVORIS).length;
}

function majCompteurFavoris() {
  const c = document.getElementById("compteur-favoris");
  if (c) c.textContent = nbFavoris();
}

function basculerFavori(id) {
  id = String(id);
  if (FAVORIS[id]) {
    delete FAVORIS[id];
  } else {
    const p = PSY.find(x => String(x.id) === id);
    FAVORIS[id] = {
      nom: p ? `${p.firstname} ${p.lastname}` : "",
      note: "",
      date: new Date().toISOString().slice(0, 10)
    };
  }
  if (!ecrireStocke(CLE_FAVORIS, FAVORIS)) {
    const statut = document.getElementById("statut");
    statut.innerHTML = '<span class="err">Impossible d\u2019enregistrer le favori (stockage du navigateur indisponible).</span>';
  }
  majCompteurFavoris();
  afficher();
}

/* Sauvegarde de la note privee, avec anti-rebond (800 ms). */
function enregistrerNote(id, texte) {
  id = String(id);
  if (!FAVORIS[id]) return;
  FAVORIS[id].note = texte;
  FAVORIS[id].date = new Date().toISOString().slice(0, 10);
  ecrireStocke(CLE_FAVORIS, FAVORIS);
}

/* Liste des cartes a afficher selon l'ecran courant. */
function cartesCourantes() {
  if (ECRAN === "recherche") return RESULTATS;
  // Vue favoris : on croise le tiroir avec les donnees actuelles.
  return Object.keys(FAVORIS).map(id => {
    const fav = FAVORIS[id];
    const p = PSY.find(x => String(x.id) === id);
    if (p) return { ...p, fav: fav };
    // Fiche disparue des donnees : on affiche le souvenir, signale.
    return {
      id: id, firstname: fav.nom.split(" ")[0] || "",
      lastname: fav.nom.split(" ").slice(1).join(" ") || fav.nom,
      fav: fav, perdue: true, languages: []
    };
  });
}

/* --- affichage : liste ou carte, recherche ou favoris --- */

function afficher() {
  document.getElementById("vue-liste").classList.toggle("actif", VUE === "liste");
  document.getElementById("vue-carte").classList.toggle("actif", VUE === "carte");
  const res = document.getElementById("resultats");
  const zone = document.getElementById("zone-carte");
  const cartes = cartesCourantes();

  if (ECRAN === "favoris") {
    const nb = nbFavoris();
    const perdues = cartes.filter(c => c.perdue).length;
    document.getElementById("statut").textContent = nb === 0
      ? "Aucun favori pour le moment."
      : `${nb} favori(s)${perdues ? ` - dont ${perdues} fiche(s) plus disponible(s)` : ""}.`;
  }

  if (VUE === "liste") {
    zone.style.display = "none";
    res.style.display = "grid";
    if (ECRAN === "favoris" && nbFavoris() === 0) {
      res.innerHTML = '<div class="info-favoris">Touche l\u2019etoile d\u2019un psychologue pendant une recherche pour le retrouver ici. Tes favoris sont enregistres uniquement sur cet appareil, sans compte.</div>';
    } else {
      res.innerHTML = cartes.map(cartePsy).join("") ||
        '<p class="err">Aucun psychologue conventionne dans ce rayon. Essaie un rayon plus large ou une ville voisine.</p>';
    }
  } else {
    res.style.display = "none";
    zone.style.display = "block";
    dessinerCarte(cartes);
  }
}

function cartePsy(p) {
  const fav = p.fav || FAVORIS[String(p.id)] || null;
  const langues = p.languages.length ? p.languages.join(", ") : "";
  const second = p.lieuProche && p.second_address;
  const adresse = second ? p.second_address : p.address;
  const complement = second ? p.second_address_additional : p.address_additional;
  return `<div class="carte-psy${p.perdue ? " perdue" : ""}">
    <div class="entete-psy">
      <h3><span class="nom">${esc(p.firstname)} ${esc(p.lastname)}</span> ${p.d != null ? `<span class="dist">${p.d.toFixed(1)} km</span>` : ""}</h3>
      <button class="etoile${fav ? " actif" : ""}" type="button" data-id="${esc(p.id)}"
        aria-label="${fav ? "Retirer de mes favoris" : "Ajouter a mes favoris"}"
        title="${fav ? "Retirer de mes favoris" : "Ajouter a mes favoris"}">
        <svg viewBox="0 0 24 24" stroke-linejoin="round"><path d="M12 2l2.9 6.3 6.9.8-5.1 4.7 1.4 6.8L12 17.2 5.9 20.6l1.4-6.8L2.2 9.1l6.9-.8Z"/></svg>
      </button>
    </div>
    <div>
      <span class="badge publique">${esc(p.public || "Public non precise")}</span>
      ${!p.visible ? '<span class="badge indispo">Aucune disponibilite (ameli)</span>' : ""}
      ${p.note ? '<span class="badge note">Ne prend pas de nouveaux patients</span>' : ""}
      ${p.teleconsultation ? '<span class="badge teleco">Seances a distance</span>' : ""}
      ${p.perdue ? '<span class="badge fiche-perdue">Fiche plus disponible</span>' : ""}
    </div>
    ${p.perdue
      ? "<p>Ce psychologue n\u2019appara\u00eet plus dans l\u2019annuaire au dernier rafra\u00eechissement. Ta note est conservee.</p>"
      : `
      <p>${esc(adresse)}${complement ? ` - ${esc(complement)}` : ""}</p>
      ${!second && p.second_address ? `<p>Autre cabinet : ${esc(p.second_address)}</p>` : ""}
      ${second && p.address ? `<p>Autre cabinet : ${esc(p.address)}</p>` : ""}
      ${langues ? `<p>Langues : ${esc(langues)}</p>` : ""}
      ${p.languages_raw && normaliser(p.languages_raw) !== normaliser(langues)
        ? `<p class="langue-originale">Tel qu'indique sur ameli : ${esc(p.languages_raw)}</p>`
        : ""}
      ${p.phone ? `<p>Tel : <a href="tel:${esc(p.phone)}">${esc(p.phone)}</a></p>`
        : (p.email ? '<p>Contact par email uniquement.</p>' : "")}
      ${p.email ? `<p>Email : <a href="mailto:${esc(p.email)}">${esc(p.email)}</a></p>` : ""}
      ${p.website ? `<p><a href="${esc(p.website)}" target="_blank" rel="noopener">Site web</a></p>` : ""}
      `}
    ${fav ? `<div class="note-privee">
      <p class="titre-note">
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>
        Ma note privee (visible uniquement sur cet appareil)
      </p>
      <textarea data-note="${esc(p.id)}" placeholder="Ex. appele le 12/12, liste d'attente, rappeler en janvier...">${esc(fav.note || "")}</textarea>
      <p class="note-meta">${fav.note ? "Note du " + esc(fav.date) : "Enregistree automatiquement sur ce telephone."}</p>
    </div>` : ""}
  </div>`;
}

/* --- carte Leaflet --- */

function dessinerCarte(cartes) {
  // Premiere ouverture : on cree la carte une seule fois.
  if (!carteLeaf) {
    carteLeaf = L.map("carte-leaf");
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 18,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
    }).addTo(carteLeaf);
    groupeMarqueurs = L.layerGroup().addTo(carteLeaf);
  }

  // On vide les marqueurs de la recherche precedente.
  groupeMarqueurs.clearLayers();

  // Vue recherche : cercle du rayon autour du point de depart.
  if (ECRAN === "recherche" && POS) {
    const rayon = parseFloat(document.getElementById("rayon").value);
    L.circle([POS.lat, POS.lon], {
      radius: rayon * 1000,
      color: "#0e7490", weight: 1.2, dashArray: "5 4",
      fillColor: "#0e7490", fillOpacity: 0.06
    }).addTo(groupeMarqueurs);
  }

  // Un marqueur par psychologue, place sur son cabinet le plus proche.
  // Vue favoris : pastilles lime pour distinguer les favoris.
  cartes.forEach(p => {
    if (p.perdue) return; // fiche disparue : plus de coordonnees connues
    const lat = p.lieuProche ? p.second_lat : p.lat;
    const lon = p.lieuProche ? p.second_lon : p.lon;
    if (lat == null || lon == null) return;
    const adresse = p.lieuProche ? p.second_address : p.address;

    const contenu = `<h4>${esc(p.firstname)} ${esc(p.lastname)}${p.d != null ? ` <span class="dist">${p.d.toFixed(1)} km</span>` : ""}</h4>
      ${p.teleconsultation ? '<span class="badge teleco">Seances a distance</span>' : ""}
      ${!p.visible ? '<span class="badge indispo">Aucune disponibilite (ameli)</span>' : ""}
      <p>${esc(adresse || "")}</p>
      ${p.phone ? `<p>Tel : <a href="tel:${esc(p.phone)}">${esc(p.phone)}</a></p>` : ""}
      ${p.email ? `<p><a href="mailto:${esc(p.email)}">${esc(p.email)}</a></p>` : ""}`;

    const couleurFond = ECRAN === "favoris" ? "#c8f169" : (p.visible ? "#0f4c81" : "#94a3b8");
    const couleurBord = ECRAN === "favoris" ? "#7cb518" : "#fff";

    L.marker([lat, lon], {
      icon: L.divIcon({
        className: "",
        html: `<div style="width:14px;height:14px;border-radius:50%;background:${couleurFond};border:2.5px solid ${couleurBord};box-shadow:0 1px 4px rgba(0,0,0,.35);"></div>`,
        iconSize: [14, 14],
        iconAnchor: [7, 7]
      })
    }).addTo(groupeMarqueurs).bindPopup(contenu);
  });

  // On cadre la carte sur les resultats.
  const avecCoord = cartes.filter(p => !p.perdue &&
    ((p.lieuProche ? p.second_lat : p.lat) != null));
  if (avecCoord.length) {
    const bounds = L.latLngBounds(ECRAN === "recherche" && POS ? [[POS.lat, POS.lon]] : []);
    avecCoord.forEach(p => {
      bounds.extend([p.lieuProche ? p.second_lat : p.lat,
                     p.lieuProche ? p.second_lon : p.lon]);
    });
    carteLeaf.fitBounds(bounds, { padding: [30, 30], maxZoom: 15 });
  } else if (ECRAN === "recherche" && POS) {
    carteLeaf.setView([POS.lat, POS.lon], 12);
  } else {
    carteLeaf.setView([48.85, 2.35], 11); // vue favoris vide ou sans coordonnees : Paris
  }

  // Leaflet calcule ses dimensions a la creation : si la carte etait
  // cachee (display:none), il faut recalculer maintenant qu'elle est visible.
  carteLeaf.invalidateSize();
}

/* --- bascule ecran recherche / favoris (V2.7) --- */

function montrerEcran(ecran) {
  ECRAN = ecran;
  document.getElementById("nav-recherche").classList.toggle("actif", ecran === "recherche");
  document.getElementById("nav-favoris").classList.toggle("actif", ecran === "favoris");
  document.getElementById("panneau-recherche").style.display = ecran === "recherche" ? "block" : "none";
  document.getElementById("panneau-favoris").style.display = ecran === "favoris" ? "block" : "none";
  afficher();
  window.scrollTo({ top: 0 });
}

/* --- demarrage --- */

async function demarrer() {
  try {
    const reponse = await fetch("data/psychologists.json");
    if (!reponse.ok) throw new Error("donnees manquantes");
    PSY = await reponse.json();
  try {
    const rm = await fetch("data/meta.json");
    if (rm.ok) {
      const meta = await rm.json();
      const d = new Date(meta.updated + "T00:00:00");
      const dateTxt = d.toLocaleDateString("fr-FR", { day: "numeric", month: "long", year: "numeric" });
      document.getElementById("statut").textContent =
        `Donn\u00e9es mises \u00e0 jour le ${dateTxt} \u2014 ${meta.count} psychologues sur ${meta.cities.length} villes.`;
      const pied = document.getElementById("couverture");
      if (pied) pied.textContent = "Villes couvertes : " + meta.cities.join(", ") + ".";
    }
  } catch (e) { /* meta absent : texte par defaut conserve */ }
  } catch (e) {
    document.getElementById("statut").innerHTML =
      '<span class="err">Impossible de charger les donnees. As-tu lance python src/make_site_data.py ?</span>';
    return;
  }
  const langues = [...new Set(PSY.flatMap(p => p.languages))].sort();
  const sel = document.getElementById("langue");
  langues.forEach(l => {
    const o = document.createElement("option");
    o.value = l;
    o.textContent = l.charAt(0).toUpperCase() + l.slice(1);
    sel.appendChild(o);
  });

  // V2.7 : derniere recherche pre-remplie au retour (tiroir 2).
  const der = lireStocke(CLE_RECHERCHE, null);
  if (der) {
    document.getElementById("cp").value = der.cp || "";
    document.getElementById("rayon").value = der.rayon;
    document.getElementById("public").value = der.public || "tous";
    document.getElementById("langue").value = der.langue || "";
    document.getElementById("nom").value = der.nom || "";
    document.getElementById("teleco").checked = !!der.teleco;
  }

  majCompteurFavoris();

  document.getElementById("cp").addEventListener("keydown", e => {
    if (e.key === "Enter") chercher();
  });
  document.getElementById("chercher").addEventListener("click", chercher);
  document.getElementById("vue-liste").addEventListener("click", () => {
    VUE = "liste"; afficher();
  });
  document.getElementById("vue-carte").addEventListener("click", () => {
    VUE = "carte"; afficher();
  });
  document.getElementById("nav-recherche").addEventListener("click", () => montrerEcran("recherche"));
  document.getElementById("nav-favoris").addEventListener("click", () => montrerEcran("favoris"));

  // Etoiles : un seul ecouteur delegue pour toutes les cartes (liste).
  document.getElementById("resultats").addEventListener("click", e => {
    const etoile = e.target.closest(".etoile");
    if (etoile) basculerFavori(etoile.dataset.id);
  });

  // Notes : sauvegarde automatique avec anti-rebond (800 ms).
  document.getElementById("resultats").addEventListener("input", e => {
    const zone = e.target.closest("textarea[data-note]");
    if (!zone) return;
    clearTimeout(minuteurNote);
    minuteurNote = setTimeout(() => {
      enregistrerNote(zone.dataset.note, zone.value);
      const meta = zone.parentElement.querySelector(".note-meta");
      if (meta) meta.textContent = "Enregistree sur ce telephone.";
    }, 800);
  });
}

demarrer();
