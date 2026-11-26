/** Campus pickup labels in bookings → canonical name used in keys below */
const KNUST_KUMASI_PICKUP_ALIASES = new Set([
    "KNUST PArage grounds/GAza",
    "KNUST Parade Grounds/Gaza",
    "KNUST Parade grounds/Gaza",
    "KNUST-Parade Grounds",
    "KNUST-Ultimate/Bomso",
    "KNUST-Gaza/Wilkado",
    // Retired labels still on older bookings
    "KNUST-Gaza",
    "KNUST-Brunei",
]);

/** Retired endpoint labels → current label (mirrors src/constants/routeLocations.js) */
const RENAMED_ENDPOINTS = new Map([
    ["Accra - Circle", "Accra Circle"],
    ["Accra - Madina/Adenta", "Adenta/Madina"],
    ["Kasoa", "Kasoa/Ablekuma"],
    ["Tema/Ashaiman", "Tema/Ashiaman"],
]);

function normalizeEndpointForWhatsApp(name) {
    if (name == null || typeof name !== "string") return name;
    const t = name.trim();
    if (KNUST_KUMASI_PICKUP_ALIASES.has(t)) return "Kumasi KNUST Campus";
    return RENAMED_ENDPOINTS.get(t) ?? t;
}

const groupLinks = {
    // Kumasi ↔ Accra Circle
    "Kumasi KNUST Campus - Accra Circle": "https://chat.whatsapp.com/BrwxTclBwxvFdgKIQrmKtV?mode=ems_copy_c",
    "Accra Circle - Kumasi KNUST Campus": "https://chat.whatsapp.com/BrwxTclBwxvFdgKIQrmKtV?mode=ems_copy_c",

    // Kumasi ↔ Adenta/Madina
    "Kumasi KNUST Campus - Adenta/Madina": "https://chat.whatsapp.com/BrwxTclBwxvFdgKIQrmKtV?mode=ems_copy_c",
    "Adenta/Madina - Kumasi KNUST Campus": "https://chat.whatsapp.com/BrwxTclBwxvFdgKIQrmKtV?mode=ems_copy_c",

    // Kumasi ↔ Kasoa/Ablekuma
    "Kumasi KNUST Campus - Kasoa/Ablekuma": "https://chat.whatsapp.com/BrwxTclBwxvFdgKIQrmKtV?mode=ems_copy_c",
    "Kasoa/Ablekuma - Kumasi KNUST Campus": "https://chat.whatsapp.com/BrwxTclBwxvFdgKIQrmKtV?mode=ems_copy_c",

    // Kumasi ↔ Tema/Ashiaman
    "Kumasi KNUST Campus - Tema/Ashiaman": "https://chat.whatsapp.com/BrwxTclBwxvFdgKIQrmKtV?mode=ems_copy_c",
    "Tema/Ashiaman - Kumasi KNUST Campus": "https://chat.whatsapp.com/BrwxTclBwxvFdgKIQrmKtV?mode=ems_copy_c",

    // Kumasi ↔ Spintex/Nungua
    "Kumasi KNUST Campus - Spintex/Nungua": "https://chat.whatsapp.com/BrwxTclBwxvFdgKIQrmKtV?mode=ems_copy_c",
    "Spintex/Nungua - Kumasi KNUST Campus": "https://chat.whatsapp.com/BrwxTclBwxvFdgKIQrmKtV?mode=ems_copy_c",

    // Obuasi ↔ Accra Circle (special case)
    "Obuasi KNUST Campus - Accra Circle": "https://chat.whatsapp.com/BrwxTclBwxvFdgKIQrmKtV?mode=ems_copy_c",
    "Accra Circle - Obuasi KNUST Campus": "https://chat.whatsapp.com/BrwxTclBwxvFdgKIQrmKtV?mode=ems_copy_c",

    // Retired routes — kept so confirmation emails for existing bookings still resolve
    "Kumasi KNUST Campus - Tarkwa": "https://chat.whatsapp.com/BrwxTclBwxvFdgKIQrmKtV?mode=ems_copy_c",
    "Tarkwa - Kumasi KNUST Campus": "https://chat.whatsapp.com/BrwxTclBwxvFdgKIQrmKtV?mode=ems_copy_c",
    "Kumasi KNUST Campus - Takoradi/Cape Coast": "https://chat.whatsapp.com/BrwxTclBwxvFdgKIQrmKtV?mode=ems_copy_c",
    "Takoradi/Cape Coast - Kumasi KNUST Campus": "https://chat.whatsapp.com/BrwxTclBwxvFdgKIQrmKtV?mode=ems_copy_c",
    "Kumasi KNUST Campus - Sunyani": "https://chat.whatsapp.com/BrwxTclBwxvFdgKIQrmKtV?mode=ems_copy_c",
    "Sunyani - Kumasi KNUST Campus": "https://chat.whatsapp.com/BrwxTclBwxvFdgKIQrmKtV?mode=ems_copy_c",
    "Kumasi KNUST Campus - Koforidua": "https://chat.whatsapp.com/BrwxTclBwxvFdgKIQrmKtV?mode=ems_copy_c",
    "Koforidua - Kumasi KNUST Campus": "https://chat.whatsapp.com/BrwxTclBwxvFdgKIQrmKtV?mode=ems_copy_c",
};


function getGroupLink(from, to) {
    const a = normalizeEndpointForWhatsApp(from);
    const b = normalizeEndpointForWhatsApp(to);
    return groupLinks[`${a} - ${b}`];
}

module.exports = { getGroupLink, normalizeEndpointForWhatsApp };
