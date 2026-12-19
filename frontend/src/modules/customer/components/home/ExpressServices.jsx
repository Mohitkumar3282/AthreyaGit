import React, { useLayoutEffect, useRef } from "react";
import { useNavigate } from "react-router-dom";
import { useLanguage } from "@core/context/LanguageContext";
import sendParcelArt from "@/assets/express/cards/send_parcel.webp";
import shopOrderArt from "@/assets/express/cards/shop_order.webp";
import cargoToHomeArt from "@/assets/express/cards/cargo_to_home.webp";
import bookRideArt from "@/assets/express/cards/book_ride.webp";
import whatsappOrderArt from "@/assets/express/cards/whatsapp_order.webp";
import "./ExpressServices.css";

/*
 * The pictures hold everything except the words, so the words can be
 * translated. All sizes in the stylesheet are relative to the card, so the
 * words stay in place on every screen.
 */
const SERVICES = [
  { key: "send", service: "home_to_home", art: sendParcelArt, title: "sendParcel", pill: "homeToHome" },
  { key: "shop", service: "shop_to_home", art: shopOrderArt, title: "shopOrder", pill: "yourFavouriteShop" },
  { key: "cargo", service: "cargo_to_home", art: cargoToHomeArt, title: "cargoToHome", pill: "fromCargoOffice" },
  { key: "ride", service: "rider_delivery", art: bookRideArt, title: "bookRide", pill: "bikeTaxi" },
];

/** One line of text, made smaller when a translation is too long for its place. */
const FitText = ({ text, className }) => {
  const ref = useRef(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    let cancelled = false;
    const fit = () => {
      if (cancelled) return;
      el.style.setProperty("--fit", 1);
      const room = el.parentElement.clientWidth;
      if (room && el.scrollWidth > room) el.style.setProperty("--fit", room / el.scrollWidth);
    };
    fit();
    // Measure again once the web font replaced the fallback font.
    document.fonts?.ready.then(fit);
    return () => {
      cancelled = true;
    };
  }, [text]);
  return (
    <span className={className}>
      <span ref={ref} className="xs-fit">{text}</span>
    </span>
  );
};

const ExpressServices = ({ onWhatsAppOrder }) => {
  const navigate = useNavigate();
  const { t } = useLanguage();

  return (
    <section className="xs-section" id="athreya-express-section">
      <div className="xs-inner">
        <h3 className="xs-heading">
          {t("whatDoYouNeed")} <span>{t("todayQuestion")}</span>
        </h3>

        <button type="button" className="xs-card xs-whatsapp" onClick={onWhatsAppOrder}>
          <img src={whatsappOrderArt} alt="" width="1172" height="165" />
          <FitText className="xs-text xs-title" text={t("whatsappOrder")} />
          <FitText className="xs-text xs-subtitle" text={t("orderEasilyOnWhatsapp")} />
          <FitText className="xs-text xs-now" text={t("orderNow")} />
        </button>

        <div className="xs-grid">
          {SERVICES.map(({ key, service, art, title, pill }) => (
            <button
              key={key}
              type="button"
              className={`xs-card xs-${key}`}
              onClick={() => navigate(`/pickup-delivery?service=${service}`)}
            >
              <img src={art} alt="" width="738" height="280" />
              <FitText className="xs-text xs-title" text={t(title)} />
              <FitText className="xs-text xs-pill" text={t(pill)} />
            </button>
          ))}
        </div>
      </div>
    </section>
  );
};

export default ExpressServices;
