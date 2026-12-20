/* Outil Psy - V2 : moteur de recherche patient + carte interactive
   Donnees : data/psychologists.json (genere par src/make_site_data.py)
   Geocodage du code postal : Geoplateforme (data.geopf.fr/geocodage)
   Carte : Leaflet + fond OpenStreetMap */

const GEO_URL = "https://data.geopf.fr/geocodage/search";
let PSY = [];
let RESULTATS = [];
let POS = null;        // { lat, lon, commune } du code postal recherche
let VUE = "liste";     // "liste" ou "carte"
let carteLeaf = null;  // objet carte Leaflet
let groupeMarqueurs = null; // couche qui contient les marqueurs psy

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
  const nom = normaliser(document.getElementById("nom").value.trim());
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

/* --- affichage : liste ou carte --- */

function afficher() {
  document.getElementById("vue-liste").classList.toggle("actif", VUE === "liste");
  document.getElementById("vue-carte").classList.toggle("actif", VUE === "carte");
  const res = document.getElementById("resultats");
  const zone = document.getElementById("zone-carte");

  if (VUE === "liste") {
    zone.style.display = "none";
    res.style.display = "grid";
    res.innerHTML = RESULTATS.map(cartePsy).join("") ||
      '<p class="err">Aucun psychologue conventionne dans ce rayon. Essaie un rayon plus large ou une ville voisine.</p>';
  } else {
    res.style.display = "none";
    zone.style.display = "block";
    dessinerCarte();
  }
}

function cartePsy(p) {
  const langues = p.languages.length ? p.languages.join(", ") : "";
  const second = p.lieuProche && p.second_address;
  const adresse = second ? p.second_address : p.address;
  const complement = second ? p.second_address_additional : p.address_additional;
  return `<div class="carte-psy">
    <h3>${esc(p.firstname)} ${esc(p.lastname)} <span class="dist">${p.d.toFixed(1)} km</span></h3>
    <div>
      <span class="badge publique">${esc(p.public || "Public non precise")}</span>
      ${!p.visible ? '<span class="badge indispo">Aucune disponibilite (ameli)</span>' : ""}
      ${p.note ? '<span class="badge note">Ne prend pas de nouveaux patients</span>' : ""}
      ${p.teleconsultation ? '<span class="badge teleco">Seances a distance</span>' : ""}
    </div>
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
  </div>`;
}

/* --- carte Leaflet --- */

function dessinerCarte() {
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

  // Point de depart : cercle du rayon de recherche.
  const rayon = parseFloat(document.getElementById("rayon").value);
  L.circle([POS.lat, POS.lon], {
    radius: rayon * 1000,
    color: "#0e7490", weight: 1.2, dashArray: "5 4",
    fillColor: "#0e7490", fillOpacity: 0.06
  }).addTo(groupeMarqueurs);

  // Un marqueur par psychologue, place sur son cabinet le plus proche.
  RESULTATS.forEach(p => {
    const lat = p.lieuProche ? p.second_lat : p.lat;
    const lon = p.lieuProche ? p.second_lon : p.lon;
    if (lat == null || lon == null) return;
    const adresse = p.lieuProche ? p.second_address : p.address;

    const contenu = `<h4>${esc(p.firstname)} ${esc(p.lastname)} <span class="dist">${p.d.toFixed(1)} km</span></h4>
      ${p.teleconsultation ? '<span class="badge teleco">Seances a distance</span>' : ""}
      ${!p.visible ? '<span class="badge indispo">Aucune disponibilite (ameli)</span>' : ""}
      <p>${esc(adresse || "")}</p>
      ${p.phone ? `<p>Tel : <a href="tel:${esc(p.phone)}">${esc(p.phone)}</a></p>` : ""}
      ${p.email ? `<p><a href="mailto:${esc(p.email)}">${esc(p.email)}</a></p>` : ""}`;

    L.marker([lat, lon], {
      icon: L.divIcon({
        className: "",
        html: `<div style="width:14px;height:14px;border-radius:50%;background:${p.visible ? "#0f4c81" : "#94a3b8"};border:2.5px solid #fff;box-shadow:0 1px 4px rgba(0,0,0,.35);"></div>`,
        iconSize: [14, 14],
        iconAnchor: [7, 7]
      })
    }).addTo(groupeMarqueurs).bindPopup(contenu);
  });

  // On cadre la carte sur les resultats.
  if (RESULTATS.length) {
    const bounds = L.latLngBounds([[POS.lat, POS.lon]]);
    RESULTATS.forEach(p => {
      const lat = p.lieuProche ? p.second_lat : p.lat;
      const lon = p.lieuProche ? p.second_lon : p.lon;
      if (lat != null && lon != null) bounds.extend([lat, lon]);
    });
    carteLeaf.fitBounds(bounds, { padding: [30, 30], maxZoom: 15 });
  } else {
    carteLeaf.setView([POS.lat, POS.lon], 12);
  }

  // Leaflet calcule ses dimensions a la creation : si la carte etait
  // cacheee (display:none), il faut recalculer maintenant qu'elle est visible.
  carteLeaf.invalidateSize();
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
}

demarrer();