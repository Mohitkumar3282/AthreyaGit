/** "tel:" link for a phone number typed by the admin, or "" when there is none. */
export const telHref = (phone) => {
  const number = String(phone || "").trim().replace(/(?!^\+)[^\d]/g, "");
  return /\d/.test(number) ? `tel:${number}` : "";
};

/** "mailto:" link for an email address, or "" when there is none. */
export const mailHref = (email) => {
  const address = String(email || "").trim();
  return address ? `mailto:${address}` : "";
};
