/**
 * Tags prédéfinis par métier. Un prestataire peut aussi créer ses propres tags ;
 * ceux-ci servent de suggestions et de vocabulaire commun (recherche web + mobile).
 * `match` : mots-clés (sans accents, en minuscules) cherchés dans la profession / catégorie.
 */
const GENERAL_TAGS = [
  'Mariage', 'Anniversaire', 'Baptême', 'Communion', 'Fiançailles', 'Dot', 'Baby shower', 'Gender reveal',
  'Soirée privée', 'Événement d’entreprise', 'Séminaire', 'Cérémonie', 'Funérailles', 'Diaspora', 'Afro', 'Premium',
];

const PROFESSION_TAGS = [
  { key: 'dj', label: 'DJ', match: ['dj', 'disc jockey', 'musique', 'sono'],
    tags: ['Mariage', 'Baptême', 'Anniversaire', 'Afrobeat', 'Coupé-décalé', 'Amapiano', 'Zouk', 'Rumba', 'Soukous', 'Gospel', 'Soirée dansante', 'Sonorisation', 'Éclairage', 'Animation micro', 'Karaoké'] },
  { key: 'wedding-planner', label: 'Wedding planner', match: ['wedding', 'mariage', 'organisateur', 'planner', 'evenement'],
    tags: ['Mariage', 'Dot', 'Mariage civil', 'Mariage religieux', 'Mariage traditionnel', 'Destination wedding', 'Coordination jour J', 'Décoration', 'Budget maîtrisé', 'Luxe', 'Fiançailles', 'Demande en mariage'] },
  { key: 'traiteur', label: 'Traiteur', match: ['traiteur', 'cuisin', 'chef', 'catering', 'restaurat'],
    tags: ['Cuisine africaine', 'Buffet', 'Cocktail', 'Plat du jour', 'Halal', 'Végétarien', 'Pâtisserie', 'Gâteau', 'Mariage', 'Anniversaire', 'Livraison', 'Service à table', 'Barbecue', 'Poisson braisé', 'Poulet DG', 'Jollof'] },
  { key: 'photographe', label: 'Photographe', match: ['photo', 'video', 'film', 'drone', 'camera'],
    tags: ['Mariage', 'Portrait', 'Famille', 'Studio', 'Reportage', 'Drone', 'Vidéaste', 'Clip', 'Produit', 'Anniversaire', 'Baptême', 'Album photo', 'Photobooth'] },
  { key: 'beaute', label: 'Beauté', match: ['beaute', 'coiff', 'maquill', 'make', 'tresse', 'esthet', 'ongle', 'barber', 'perruque', 'soin'],
    tags: ['Coiffure', 'Tresses', 'Tissage', 'Perruque', 'Locks', 'Maquillage', 'Maquillage mariée', 'Manucure', 'Pose d’ongles', 'Soin visage', 'Barbier', 'Coiffure mariée', 'À domicile', 'Henné'] },
  { key: 'decoration', label: 'Décoration', match: ['decor', 'fleur', 'floral', 'ballon', 'mobilier', 'location'],
    tags: ['Décoration de salle', 'Fleurs', 'Ballons', 'Arche', 'Mariage', 'Anniversaire', 'Baby shower', 'Location de matériel', 'Chaises et tables', 'Thème africain', 'Wax', 'Table d’honneur'] },
  { key: 'couture', label: 'Couture et mode', match: ['couture', 'mode', 'stylis', 'tailleur', 'wax', 'pagne', 'fashion', 'vetement'],
    tags: ['Couture sur mesure', 'Wax', 'Pagne', 'Robe de mariée', 'Tenue traditionnelle', 'Costume', 'Retouche', 'Mariage', 'Uniformes', 'Stylisme'] },
  { key: 'demenagement', label: 'Déménagement et transport', match: ['demenag', 'transport', 'livraison', 'camion', 'fret', 'chauffeur'],
    tags: ['Déménagement', 'Camion avec chauffeur', 'Manutention', 'Emballage', 'Garde-meuble', 'Transport de colis', 'Envoi vers l’Afrique', 'Livraison', 'Longue distance'] },
  { key: 'peinture', label: 'Peinture et bâtiment', match: ['peintr', 'batiment', 'renov', 'macon', 'plomb', 'electric', 'carrel', 'menuis', 'travaux', 'bricol'],
    tags: ['Peinture maison', 'Peinture intérieure', 'Peinture extérieure', 'Rénovation', 'Carrelage', 'Plomberie', 'Électricité', 'Menuiserie', 'Plâtrerie', 'Montage de meubles', 'Petits travaux'] },
  { key: 'menage', label: 'Ménage et entretien', match: ['menage', 'nettoy', 'entretien', 'repass', 'jardin', 'garde'],
    tags: ['Ménage', 'Nettoyage après événement', 'Repassage', 'Jardinage', 'Garde d’enfants', 'Aide à domicile', 'Fin de bail'] },
  { key: 'animation', label: 'Animation et spectacle', match: ['anim', 'spectacle', 'danse', 'danseur', 'chanteur', 'orchestre', 'groupe', 'magic', 'mc', 'presentateur', 'artiste'],
    tags: ['Danse africaine', 'Troupe', 'Chanteur', 'Orchestre live', 'Maître de cérémonie', 'Animation enfants', 'Magicien', 'Percussions', 'Mariage', 'Spectacle', 'Gospel'] },
  { key: 'lieu', label: 'Salles et lieux', match: ['salle', 'lieu', 'venue', 'chateau', 'domaine', 'reception'],
    tags: ['Salle de réception', 'Salle des fêtes', 'Domaine', 'Jardin', 'Terrasse', 'Mariage', 'Séminaire', 'Capacité 100+', 'Traiteur sur place'] },
];

function strip(s) {
  return String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

/** Tags suggérés pour une profession (texte libre) : métier trouvé + tags généraux. */
function presetTagsFor(profession) {
  const p = strip(profession);
  const found = p ? PROFESSION_TAGS.filter((e) => e.match.some((m) => p.includes(m))) : [];
  const list = [...found.flatMap((e) => e.tags), ...GENERAL_TAGS];
  return [...new Set(list)];
}

function allPresetTags() {
  return [...new Set([...PROFESSION_TAGS.flatMap((e) => e.tags), ...GENERAL_TAGS])];
}

module.exports = { GENERAL_TAGS, PROFESSION_TAGS, presetTagsFor, allPresetTags };
