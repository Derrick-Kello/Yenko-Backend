const groupLinks = {
  // Kumasi ↔ Accra Circle
  "Kumasi KNUST Campus - Accra - Circle": "https://chat.whatsapp.com/Ca2aBZkUPshAl2pvbh39he",
  "Accra - Circle - Kumasi KNUST Campus": "https://chat.whatsapp.com/Ca2aBZkUPshAl2pvbh39he",

  // Kumasi ↔ Kasoa
  "Kumasi KNUST Campus - Kasoa": "https://chat.whatsapp.com/Hkd9XkhdjXIHioufdKxb5p?mode=ac_t",
  "Kasoa - Kumasi KNUST Campus": "https://chat.whatsapp.com/Hkd9XkhdjXIHioufdKxb5p?mode=ac_t",

  // Kumasi ↔ Tarkwa
  "Kumasi KNUST Campus - Tarkwa": "https://chat.whatsapp.com/IxWdcYR7xQV9IKKmgW2pLr",
  "Tarkwa - Kumasi KNUST Campus": "https://chat.whatsapp.com/IxWdcYR7xQV9IKKmgW2pLr",

  // Kumasi ↔ Takoradi/Cape Coast
  "Kumasi KNUST Campus - Takoradi/Cape Coast": "https://chat.whatsapp.com/D32j2I7LclsAUiybzHJbRD?mode=ac_t",
  "Takoradi/Cape Coast - Kumasi KNUST Campus": "https://chat.whatsapp.com/D32j2I7LclsAUiybzHJbRD?mode=ac_t",

  // Kumasi ↔ Tema/Ashaiman
  "Kumasi KNUST Campus - Tema/Ashiaman": "https://chat.whatsapp.com/IF7dEkKjzX3KHVS7aEh4XY",
  "Tema/Ashiaman - Kumasi KNUST Campus": "https://chat.whatsapp.com/IF7dEkKjzX3KHVS7aEh4XY",

  // Kumasi ↔ Sunyani
  "Kumasi KNUST Campus - Sunyani": "https://chat.whatsapp.com/DVzwCeGw6J8JtypieWHARw?mode=ac_t",
  "Sunyani - Kumasi KNUST Campus": "https://chat.whatsapp.com/DVzwCeGw6J8JtypieWHARw?mode=ac_t",

  // Kumasi ↔ Koforidua
  "Kumasi KNUST Campus - Koforidua": "https://chat.whatsapp.com/EJpkld07PGDHVMVjUzf97Q?mode=ac_t",
  "Koforidua - Kumasi KNUST Campus": "https://chat.whatsapp.com/EJpkld07PGDHVMVjUzf97Q?mode=ac_t",

  // Obuasi ↔ Accra Circle (special case)
  "Accra - Circle - Obuasi KNUST Campus": "https://chat.whatsapp.com/BqXyHEICwwP7XxEhco0U6E",
  "Obuasi KNUST Campus - Accra - Circle": "https://chat.whatsapp.com/BqXyHEICwwP7XxEhco0U6E"
};

  
  function getGroupLink(from, to) {
    return groupLinks[`${from} - ${to}`];
  }
  
  module.exports = { getGroupLink };
  