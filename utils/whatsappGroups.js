const groupLinks = {
    "Kumasi KNUST Campus - Accra - Circle": "https://chat.whatsapp.com/abc123",
    "Accra - Circle - Kumasi KNUST Campus": "https://chat.whatsapp.com/abc123",
    "Kumasi KNUST Campus - Tarkwa": "https://chat.whatsapp.com/def456",
    "Tarkwa - Kumasi KNUST Campus": "https://chat.whatsapp.com/def456",
    "Kumasi KNUST Campus - Tema": "https://chat.whatsapp.com/ghi789",
    "Tema - Kumasi KNUST Campus": "https://chat.whatsapp.com/ghi789",
    "Kumasi KNUST Campus - Tamale": "https://chat.whatsapp.com/jkl012",
    "Tamale - Kumasi KNUST Campus": "https://chat.whatsapp.com/jkl012",
    "Kumasi KNUST Campus - Accra - Madina": "https://chat.whatsapp.com/mno345",
    "Accra - Madina - Kumasi KNUST Campus": "https://chat.whatsapp.com/mno345",
  };
  
  function getGroupLink(from, to) {
    return groupLinks[`${from} - ${to}`];
  }
  
  module.exports = { getGroupLink };
  