const groupLinks = {
    "Kumasi KNUST Campus - Accra - Circle": "https://chat.whatsapp.com/Ca2aBZkUPshAl2pvbh39he",
    "Accra - Circle - Kumasi KNUST Campus": "https://chat.whatsapp.com/Ca2aBZkUPshAl2pvbh39he",
    "Kumasi KNUST Campus - Tarkwa": "https://chat.whatsapp.com/IxWdcYR7xQV9IKKmgW2pLr",
    "Tarkwa - Kumasi KNUST Campus": "https://chat.whatsapp.com/IxWdcYR7xQV9IKKmgW2pLr",
    "Kumasi KNUST Campus - Tema": "https://chat.whatsapp.com/IF7dEkKjzX3KHVS7aEh4XY",
    "Tema - Kumasi KNUST Campus": "https://chat.whatsapp.com/IF7dEkKjzX3KHVS7aEh4XY",
    "Kumasi KNUST Campus - Tamale": "https://chat.whatsapp.com/FIxKocNEEHY9j4ebygc4eA",
    "Tamale - Kumasi KNUST Campus": "https://chat.whatsapp.com/FIxKocNEEHY9j4ebygc4eA",
    "Kumasi KNUST Campus - Accra - Madina": "https://chat.whatsapp.com/Ca2aBZkUPshAl2pvbh39he",
    "Accra - Madina - Kumasi KNUST Campus": "https://chat.whatsapp.com/Ca2aBZkUPshAl2pvbh39he",
    "Accra - Circle - Obuasi KNUST Campus": "https://chat.whatsapp.com/BqXyHEICwwP7XxEhco0U6E",
    "Obuasi KNUST Campus - Accra - Circle": "https://chat.whatsapp.com/BqXyHEICwwP7XxEhco0U6E",
    "Kumasi - Asafo - Obuasi KNUST Campus": "https://chat.whatsapp.com/KBxsKyliEstJBjbAacAzdZ",
    "Obuasi KNUST Campus - Kumasi - Asafo": "https://chat.whatsapp.com/KBxsKyliEstJBjbAacAzdZ",
  };
  
  function getGroupLink(from, to) {
    return groupLinks[`${from} - ${to}`];
  }
  
  module.exports = { getGroupLink };
  