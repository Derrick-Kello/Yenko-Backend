/** Campus pickup labels in bookings → canonical name used in keys below */
const KNUST_KUMASI_PICKUP_ALIASES = new Set([
    "KNUST PArage grounds/GAza",
    "KNUST Parade Grounds/Gaza",
    "KNUST-Parade Grounds",
    "KNUST-Gaza",
    "KNUST-Brunei",
]);

function normalizeEndpointForWhatsApp(name) {
    if (name == null || typeof name !== "string") return name;
    const t = name.trim();
    if (KNUST_KUMASI_PICKUP_ALIASES.has(t)) return "Kumasi KNUST Campus";
    return t;
}

const groupLinks = {
    // Kumasi ↔ Accra Circle
    "Kumasi KNUST Campus - Accra - Circle": "https://chat.whatsapp.com/BrwxTclBwxvFdgKIQrmKtV?mode=ems_copy_c",
    "Accra - Circle - Kumasi KNUST Campus": "https://chat.whatsapp.com/BrwxTclBwxvFdgKIQrmKtV?mode=ems_copy_c",

    // Kumasi ↔ Kasoa
    "Kumasi KNUST Campus - Kasoa": "https://chat.whatsapp.com/BrwxTclBwxvFdgKIQrmKtV?mode=ems_copy_c",
    "Kasoa - Kumasi KNUST Campus": "https://chat.whatsapp.com/BrwxTclBwxvFdgKIQrmKtV?mode=ems_copy_c",

    // Kumasi ↔ Tarkwa
    "Kumasi KNUST Campus - Tarkwa": "https://chat.whatsapp.com/BrwxTclBwxvFdgKIQrmKtV?mode=ems_copy_c",
    "Tarkwa - Kumasi KNUST Campus": "https://chat.whatsapp.com/BrwxTclBwxvFdgKIQrmKtV?mode=ems_copy_c",

    // Kumasi ↔ Takoradi/Cape Coast
    "Kumasi KNUST Campus - Takoradi/Cape Coast": "https://chat.whatsapp.com/BrwxTclBwxvFdgKIQrmKtV?mode=ems_copy_c",
    "Takoradi/Cape Coast - Kumasi KNUST Campus": "https://chat.whatsapp.com/BrwxTclBwxvFdgKIQrmKtV?mode=ems_copy_c",

    // Kumasi ↔ Tema/Ashaiman
    "Kumasi KNUST Campus - Tema/Ashiaman": "https://chat.whatsapp.com/BrwxTclBwxvFdgKIQrmKtV?mode=ems_copy_c",
    "Tema/Ashiaman - Kumasi KNUST Campus": "https://chat.whatsapp.com/BrwxTclBwxvFdgKIQrmKtV?mode=ems_copy_c",

    // Kumasi ↔ Sunyani
    "Kumasi KNUST Campus - Sunyani": "https://chat.whatsapp.com/BrwxTclBwxvFdgKIQrmKtV?mode=ems_copy_c",
    "Sunyani - Kumasi KNUST Campus": "https://chat.whatsapp.com/BrwxTclBwxvFdgKIQrmKtV?mode=ems_copy_c",

    // Kumasi ↔ Koforidua
    "Kumasi KNUST Campus - Koforidua": "https://chat.whatsapp.com/BrwxTclBwxvFdgKIQrmKtV?mode=ems_copy_c",
    "Koforidua - Kumasi KNUST Campus": "https://chat.whatsapp.com/BrwxTclBwxvFdgKIQrmKtV?mode=ems_copy_c",

    // Obuasi ↔ Accra Circle (special case)
    "Accra - Circle - Obuasi KNUST Campus": "https://chat.whatsapp.com/BrwxTclBwxvFdgKIQrmKtV?mode=ems_copy_c",
    "Obuasi KNUST Campus - Accra - Circle": "https://chat.whatsapp.com/BrwxTclBwxvFdgKIQrmKtV?mode=ems_copy_c"
};


function getGroupLink(from, to) {
    const a = normalizeEndpointForWhatsApp(from);
    const b = normalizeEndpointForWhatsApp(to);
    return groupLinks[`${a} - ${b}`];
}

module.exports = { getGroupLink, normalizeEndpointForWhatsApp };