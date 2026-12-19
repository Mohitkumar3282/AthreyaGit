import React, { useState, useEffect, useMemo } from "react";
import { useNavigate } from "react-router-dom";
import { 
  Search, 
  Mic, 
  ChevronDown, 
  Languages, 
  ShoppingCart, 
  Package, 
  LayoutGrid, 
  FileText, 
  Tag, 
  Bus,
  Volume2,
  Sparkles,
  MessageSquare
} from "lucide-react";
import { motion } from "framer-motion";
import Lottie from "lottie-react";
import deliveryRiding from "@/assets/Delivery Riding.json";
import ExpressServices from "../components/home/ExpressServices";
import { useLocation } from "../context/LocationContext";
import { useCart } from "../context/CartContext";
import { useSettings } from "@core/context/SettingsContext";
import { useAuth } from "@core/context/AuthContext";
import { useLanguage } from "@core/context/LanguageContext";
import Translated from "@shared/components/Translated";
import { getSpeechRecognitionConstructor, getSpeechRecognitionLocale } from "@shared/utils/speechRecognition";
import { LANGUAGES } from "@core/i18n/dictionary";
import LanguagePicker from "@shared/components/LanguagePicker";
import { cn } from "@/lib/utils";
import LocationDrawer from "../components/shared/LocationDrawer";
import LogoTransparent from "@/assets/LogoTransparent.png";
import LogoWhiteBike from "@/assets/LogoWhiteBike.png";
import { customerApi } from "../services/customerApi";
import { applyCloudinaryTransform } from "@/core/utils/imageUtils";
import { getAreaName, getTeluguAreaName } from "../components/shared/MainLocationHeader";
import { getTeluguCategoryName } from "@shared/utils/categoryTranslations";
import ProductCard from "../components/shared/ProductCard";
import { openWhatsApp } from "@/shared/utils/whatsapp";
import { getLegacyStatusFromOrder } from "@shared/utils/orderStatus";
import LiveBanner from "../components/banner/LiveBanner";

// Module-level variable to track if the brand animation has played in this SPA session
let hasBikePlayedGlobal = false;

const Home = () => {
  const navigate = useNavigate();
  const { currentLocation } = useLocation();
  const { cartCount, cart } = useCart();
  const { settings } = useSettings();
  const { user } = useAuth();
  const { language, translateText } = useLanguage();
  const [isLocationOpen, setIsLocationOpen] = useState(false);
  const [categories, setCategories] = useState([]);
  const [headerCategories, setHeaderCategories] = useState([]);
  const [shops, setShops] = useState([]);
  const [liveOrder, setLiveOrder] = useState(null);

  // Search & Voice Search States on Home Page
  const [searchQuery, setSearchQuery] = useState("");
  const [isListening, setIsListening] = useState(false);
  const [isSearchView, setIsSearchView] = useState(false);
  const [allProducts, setAllProducts] = useState([]);
  const [isSearchLoading, setIsSearchLoading] = useState(false);

  // Derive nearby store names dynamically for the search placeholder
  const nearbyStoreNames = useMemo(() => {
    return shops
      .map(s => (s.shopName || s.name)?.trim())
      .filter(Boolean);
  }, [shops]);

  // Always lead with the customer's actual chosen area, so the placeholder never
  // implies they're still browsing a different town. Real nearby store names
  // (which can be named after a place other than where the customer is) only
  // follow it, never replace it.
  const searchPhrases = useMemo(() => {
    const area = getAreaName(currentLocation) || currentLocation?.city;
    const areaPhrase = area && area !== "Select Location" ? `"${area} stores"` : '"nearby stores"';
    const storePhrases = nearbyStoreNames.slice(0, 4).map(name => `"${name}"`);
    return [areaPhrase, ...storePhrases, '"groceries"', '"supermarket"', '"fresh items"'];
  }, [nearbyStoreNames, currentLocation]);

  const [searchPlaceholder, setSearchPlaceholder] = useState("Search nearby stores...");
  const [typingState, setTypingState] = useState({
    textIndex: 0,
    charIndex: 0,
    isDeleting: false,
    isPaused: false,
  });

  useEffect(() => {
    setTypingState({ textIndex: 0, charIndex: 0, isDeleting: false, isPaused: false });
  }, [searchPhrases]);

  useEffect(() => {
    if (language !== "en") return undefined;
    if (!searchPhrases || searchPhrases.length === 0) return;
    const { textIndex, charIndex, isDeleting, isPaused } = typingState;
    const safeTextIndex = textIndex % searchPhrases.length;
    const currentPhrase = searchPhrases[safeTextIndex] || '';

    if (isPaused) {
      const timeout = setTimeout(() => {
        setTypingState((prev) => ({
          ...prev,
          isPaused: false,
          isDeleting: true,
        }));
      }, 2000);
      return () => clearTimeout(timeout);
    }

    const timeout = setTimeout(
      () => {
        if (!isDeleting) {
          if (charIndex < currentPhrase.length) {
            setSearchPlaceholder(`Search ${currentPhrase.substring(0, charIndex + 1)}...`);
            setTypingState((prev) => ({
              ...prev,
              charIndex: prev.charIndex + 1,
            }));
          } else {
            setTypingState((prev) => ({ ...prev, isPaused: true }));
          }
        } else {
          if (charIndex > 0) {
            setSearchPlaceholder(`Search ${currentPhrase.substring(0, charIndex - 1)}...`);
            setTypingState((prev) => ({
              ...prev,
              charIndex: prev.charIndex - 1,
            }));
          } else {
            setTypingState((prev) => ({
              ...prev,
              isDeleting: false,
              textIndex: (prev.textIndex + 1) % searchPhrases.length,
            }));
          }
        }
      },
      isDeleting ? 40 : 80
    );

    return () => clearTimeout(timeout);
  }, [typingState, searchPhrases, language]);

  useEffect(() => {
    if (language === "en") return undefined;
    let cancelled = false;
    translateText("Search nearby stores...", language).then((value) => {
      if (!cancelled) setSearchPlaceholder(value);
    });
    return () => { cancelled = true; };
  }, [language, translateText]);


  // Voice Search Logic (Direct on Home Page)
  const handleVoiceSearch = () => {
    const SpeechRecognition = getSpeechRecognitionConstructor();
    if (!SpeechRecognition) {
      alert('Voice search is not supported in your browser. Please try Chrome.');
      return;
    }

    const recognition = new SpeechRecognition();
    recognition.lang = getSpeechRecognitionLocale(language);
    recognition.continuous = false;
    recognition.interimResults = false;

    recognition.onstart = () => {
      setIsListening(true);
      setSearchQuery('');
      setIsSearchView(true);
    };
    
    recognition.onend = () => {
      setIsListening(false);
    };
    
    recognition.onresult = (event) => {
      let transcript = '';
      for (let i = event.resultIndex; i < event.results.length; ++i) {
        transcript += event.results[i][0].transcript;
      }
      if (transcript) {
        setSearchQuery(transcript);
      }
    };

    recognition.onerror = (event) => {
      console.error('Speech recognition error:', event.error);
      setIsListening(false);
    };

    try {
      recognition.start();
    } catch (e) {
      console.error('Recognition start error:', e);
      setIsListening(false);
    }
  };

  // Every category node (header / category / sub-category) whose name matches
  // the query, so searching "milk" finds the "Milk Products" category.
  const matchingCategories = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return [];
    const out = [];
    const walk = (nodes) => {
      (nodes || []).forEach((node) => {
        const id = node._id || node.id;
        const name = node.name || "";
        if (
          id &&
          name.trim().toLowerCase() !== "all" &&
          (name.toLowerCase().includes(q) ||
            (getTeluguCategoryName(name) || "").toLowerCase().includes(q))
        ) {
          out.push({ id, name, image: node.image });
        }
        walk(node.children);
      });
    };
    walk(headerCategories);
    return out.slice(0, 8);
  }, [searchQuery, headerCategories]);

  const visibleCategories = useMemo(
    () => matchingCategories.filter(
      (cat) => !allProducts.some((p) => (p.name || "").trim().toLowerCase() === (cat.name || "").trim().toLowerCase()),
    ),
    [matchingCategories, allProducts],
  );

  // Server-side product search (debounced): products whose name matches PLUS
  // the products inside any matching category, not just the first page of
  // nearby products.
  useEffect(() => {
    const q = searchQuery.trim();
    if (!isSearchView || !q) {
      setAllProducts([]);
      return undefined;
    }
    const hasValidLocation =
      Number.isFinite(currentLocation?.latitude) &&
      Number.isFinite(currentLocation?.longitude);
    if (!hasValidLocation) return undefined;

    let cancelled = false;
    const timer = setTimeout(async () => {
      setIsSearchLoading(true);
      try {
        const geo = { lat: currentLocation.latitude, lng: currentLocation.longitude };
        const requests = [
          customerApi.getProducts({ search: q, limit: 40, ...geo }),
          ...matchingCategories.slice(0, 2).map((c) =>
            customerApi.getProducts({ category: c.id, limit: 40, ...geo }),
          ),
        ];
        let responses = await Promise.allSettled(requests);
        const hasAny = responses.some(
          (r) => r.status === "fulfilled" && r.value?.data?.success &&
            (r.value.data.results?.length || r.value.data.result?.items?.length || r.value.data.result?.length),
        );
        // Outside every shop's delivery radius the location-limited search is
        // empty; search all shops so the product is still found.
        if (!hasAny) {
          responses = await Promise.allSettled([
            customerApi.getProducts({ search: q, limit: 40 }),
            ...matchingCategories.slice(0, 2).map((cat) =>
              customerApi.getProducts({ category: cat.id, limit: 40 }),
            ),
          ]);
        }
        const byId = new Map();
        responses.forEach((r) => {
          if (r.status !== "fulfilled" || !r.value?.data?.success) return;
          const raw = r.value.data.result;
          const list = Array.isArray(r.value.data.results)
            ? r.value.data.results
            : Array.isArray(raw?.items)
            ? raw.items
            : Array.isArray(raw)
            ? raw
            : [];
          list.forEach((prod) => {
            if (!byId.has(prod._id)) {
              byId.set(prod._id, {
                ...prod,
                id: prod._id,
                image: prod.mainImage || prod.image || "https://images.unsplash.com/photo-1550989460-0adf9ea622e2?auto=format&fit=crop&q=80&w=400&h=400",
                price: prod.salePrice || prod.price,
                originalPrice: prod.price,
                weight: prod.weight || "1 unit",
                deliveryTime: "8-15 mins",
              });
            }
          });
        });
        if (!cancelled) setAllProducts(Array.from(byId.values()));
      } catch (error) {
        console.error("Error searching products:", error);
      } finally {
        if (!cancelled) setIsSearchLoading(false);
      }
    }, 300);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [isSearchView, searchQuery, currentLocation, matchingCategories]);

  const filteredProducts = allProducts;

  const filteredShops = useMemo(() => {
    if (!searchQuery.trim()) return [];
    return shops.filter(s =>
      s.shopName?.toLowerCase().includes(searchQuery.toLowerCase()) ||
      s.locality?.toLowerCase().includes(searchQuery.toLowerCase()) ||
      (typeof s.category === "string" && s.category.toLowerCase().includes(searchQuery.toLowerCase()))
    );
  }, [searchQuery, shops]);

  useEffect(() => {
    // Guests have no orders — skip the call (it would only 401).
    if (!user) return;
    customerApi.getMyOrders()
      .then(res => {
        const items = res.data?.result?.items || res.data?.results || [];
        if (Array.isArray(items)) {
          const active = items.find(order => {
            const status = getLegacyStatusFromOrder(order);
            return ["pending", "confirmed", "packed", "out_for_delivery"].includes(status);
          });
          if (active) {
            setLiveOrder(active);
          }
        }
      })
      .catch(e => console.log("Guest session or no live orders:", e));
  }, [user]);

  // Session-bound brand animation state
  const [showBikeAnimation, setShowBikeAnimation] = useState(() => {
    return !hasBikePlayedGlobal;
  });

  useEffect(() => {
    if (showBikeAnimation) {
      hasBikePlayedGlobal = true;
    }
  }, [showBikeAnimation]);

  // Fetch categories once on mount
  useEffect(() => {
    customerApi.getCategories({ tree: true })
      .then(res => {
        if (res.data?.success) {
          const tree = res.data.results || res.data.result || [];
          
          const headers = tree.filter((header) => (header.name || '').trim().toLowerCase() !== 'all');
          setHeaderCategories(headers);

          const flatCategories = [];
          tree
            .filter((header) => (header.name || '').trim().toLowerCase() !== 'all')
            .forEach((header) => {
              const children = header.children || [];
              if (children.length > 0) {
                children.forEach((cat) => {
                  const catId = cat._id || cat.id;
                  if (catId && !flatCategories.some(existing => existing.id === catId)) {
                    flatCategories.push({
                      id: catId,
                      _id: catId,
                      name: cat.name,
                      image: cat.image,
                    });
                  }
                });
              } else {
                const headerId = header._id || header.id;
                if (headerId && !flatCategories.some(existing => existing.id === headerId)) {
                  flatCategories.push({
                    id: headerId,
                    _id: headerId,
                    name: header.name,
                    image: header.image,
                  });
                }
              }
            });
          setCategories(flatCategories);
        }
      })
      .catch(e => console.error("Error fetching categories:", e))
      .finally(() => {
        // Tell the splash screen the page has its above-the-fold content.
        //
        // SplashScreen has always waited for this signal on the Home route,
        // but nothing ever sent it, so every landing-page load sat through the
        // full 1.5s safety timeout before the splash would clear. Firing it
        // here (on settle, not just success — a failed fetch must not pin the
        // splash open either) lets the splash leave as soon as we have data.
        //
        // Both are set because the splash only installs __resolveHomeData__
        // after its intro finishes; if categories land before that, it reads
        // the __homeDataLoaded__ flag instead.
        window.__homeDataLoaded__ = true;
        window.__resolveHomeData__?.();
      });
  }, []);

  // Fetch nearby sellers when coordinates change
  useEffect(() => {
    if (currentLocation?.latitude && currentLocation?.longitude) {
      customerApi.getNearbySellers({ lat: currentLocation.latitude, lng: currentLocation.longitude })
        .then(async (res) => {
          if (!res.data?.success) return;
          const nearby = res.data.results || res.data.result || [];
          if (nearby.length > 0) {
            setShops(nearby);
            return;
          }
          // Outside every shop's delivery radius: still show all shops (they
          // stay visible, ordering is checked at checkout).
          const all = await customerApi.getNearbySellers({});
          setShops(all.data?.results || all.data?.result || []);
        })
        .catch(e => console.error("Error fetching shops:", e));
    } else {
      // No location yet: show all shops instead of an empty home page.
      customerApi.getNearbySellers({})
        .then(res => setShops(res.data?.results || res.data?.result || []))
        .catch(e => console.error("Error fetching shops:", e));
    }
  }, [currentLocation?.latitude, currentLocation?.longitude]);


  // Helper to map category navigation to database IDs if found
  const getCategoryPath = (name, fallback) => {
    const found = categories.find(c => 
      c.name.toLowerCase().includes(name.toLowerCase()) || 
      (c.slug && c.slug.toLowerCase().includes(name.toLowerCase()))
    );
    return found ? `/category/${found._id || found.id}` : fallback;
  };



  // Build category lists dynamically from DB, or fallback to mock if empty
  const dynamicCategories = categories.length > 0 
    ? categories.map(c => ({
        label: c.name,
        teluguLabel: getTeluguCategoryName(c.name) || c.name,
        image: c.image || "https://cdn.grofers.com/cdn-cgi/image/f=auto,fit=scale-down,q=70,metadata=none,w=270/layout-engine/2022-11/Slice-1_9.png",
        path: `/category/${c._id || c.id}`
      }))
    : [];

  const categorySource = headerCategories.length > 0 ? headerCategories : categories;

  // Build header category lists dynamically from DB, or fallback to mock if empty
  const dynamicHeaderCategories = categorySource.length > 0 
    ? categorySource.map(c => ({
        label: c.name,
        teluguLabel: getTeluguCategoryName(c.name) || c.name,
        image: c.image || "https://cdn.grofers.com/cdn-cgi/image/f=auto,fit=scale-down,q=70,metadata=none,w=270/layout-engine/2022-11/Slice-1_9.png",
        path: `/category/${c._id || c.id || encodeURIComponent(c.name)}`
      }))
    : [];

  // Helper to map shop navigation to database IDs if found
  const getShopPath = (name, fallback) => {
    const found = shops.find(s => 
      s.shopName.toLowerCase().includes(name.toLowerCase())
    );
    return found ? `/shops/${found._id || found.id}` : fallback;
  };

  // 1. Quick categories row
  const quickCategoriesList = dynamicHeaderCategories.length > 0
    ? [...dynamicHeaderCategories.slice(0, 6), { label: "More", teluguLabel: "మరిన్ని", isMore: true, path: "/categories" }]
    : [];

  const dailyNeedsCategoryIds = settings?.dailyNeedsCategoryIds || [];
  const mappedDailyNeedsCategories = dailyNeedsCategoryIds
    .map(id => {
      return categories.find(c => (c._id || c.id) === id) || 
             headerCategories.find(h => (h._id || h.id) === id);
    })
    .filter(Boolean);

  // 2. Today's Needs list
  const todaysNeedsList = mappedDailyNeedsCategories.length > 0
    ? mappedDailyNeedsCategories.map(c => ({
        label: c.name,
        teluguLabel: getTeluguCategoryName(c.name) || c.name,
        image: c.image || "https://cdn.grofers.com/cdn-cgi/image/f=auto,fit=scale-down,q=70,metadata=none,w=270/layout-engine/2022-11/Slice-1_9.png",
        path: `/category/${c._id || c.id}`
      }))
    : (dynamicCategories.length > 0
        ? dynamicCategories.slice(0, 6)
        : []);

  // 3. Exclusive Partners
  const partnerStores = shops.map(shop => ({
    name: shop.shopName,
    teluguName: shop.locality || "",
    rating: shop.rating || "New",
    time: shop.storeTimings || "20-30 mins",
    isOpen: shop.isOpen !== false,
    image: applyCloudinaryTransform(shop.shopLogo || shop.shopBanner || "https://images.unsplash.com/photo-1534723452862-4c874018d66d?q=80&w=400&fit=crop"),
    path: `/shops/${shop._id || shop.id}`
  }));


  const handleWhatsAppOrder = () => {
    const numberCandidate = settings?.whatsappNumber || settings?.supportPhone || "";
    const rawNumber = String(numberCandidate).replace(/[^\d]/g, "");
    
    let targetNumber = "";
    if (rawNumber.length === 10) {
      targetNumber = `91${rawNumber}`;
    } else if (rawNumber.length > 10) {
      targetNumber = rawNumber;
    }

    if (!targetNumber) {
      alert("WhatsApp number is not configured in settings yet. Please set it in Admin Settings.");
      return;
    }

    const customerAddress =
      currentLocation?.name ||
      currentLocation?.address ||
      currentLocation?.formattedAddress ||
      currentLocation?.locationName ||
      (currentLocation?.city ? `${currentLocation.city}${currentLocation.pincode ? `, ${currentLocation.pincode}` : ''}` : "") ||
      "Not specified";

    const customerName = user?.name || user?.fullName || "";
    const customerPhone = user?.phone || user?.phoneNumber || user?.mobile || "";

    let itemsText = "- ";
    if (Array.isArray(cart) && cart.length > 0) {
      itemsText = cart.map((item) => {
        const title = item.name || item.title || "Item";
        const qty = item.quantity || 1;
        const price = item.salePrice || item.price ? ` (₹${item.salePrice || item.price})` : "";
        return `• ${title} x ${qty}${price}`;
      }).join("\n");
    }

    let message = `Hello Athreya Delivery,\nI would like to place an order.`;

    if (customerName || customerPhone) {
      message += `\n\nCustomer: ${customerName}${customerPhone ? ` (${customerPhone})` : ''}`;
    }

    message += `\n\nDelivery Location:\n${customerAddress}`;
    message += `\n\nMy Order Details:\n${itemsText}`;

    openWhatsApp(targetNumber, message);
  };

  return (
    <div className="min-h-screen bg-[#042A0F] text-white font-sans pb-4 overflow-x-hidden">
      
      {/* 1. Header Row */}
      <div className="flex items-center justify-between px-4 pt-3 pb-2 bg-[#042A0F] relative overflow-hidden">
        
        {/* Left Section: Logo, Divider, Location */}
        <div className="flex items-center gap-1.5 min-w-0 flex-1 pl-1">
          <div onClick={() => navigate("/")} className="cursor-pointer shrink-0 flex items-center gap-1.5">
            <img src={LogoWhiteBike} alt="Athreya Delivery" className="h-8 sm:h-9 w-auto object-contain" />
            <div className="flex flex-col items-start leading-none font-sans">
              <span className="text-[12px] sm:text-[12.5px] font-black text-white tracking-wide uppercase">ATHREYA</span>
              <span className="text-[10px] sm:text-[11px] font-extrabold text-amber-400 tracking-[0.12em] mt-0.5 uppercase">DELIVERY</span>
            </div>
          </div>

          <div className="h-7 w-px bg-white/20 mx-1 shrink-0" />

          {/* Location Dropdown */}
          <div 
            onClick={() => setIsLocationOpen(true)}
            className="flex flex-col items-start cursor-pointer group active:opacity-90 min-w-0 flex-1 pl-0.5"
          >
            <div className="flex items-center gap-1 text-white min-w-0 w-full">
              <span className="text-red-500 text-sm shrink-0">📍</span>
              <span className="block text-[12px] font-black tracking-tight leading-none group-hover:underline truncate">
                {getAreaName(currentLocation)}
              </span>
              <ChevronDown size={12} className="opacity-80 shrink-0" />
            </div>
            {getTeluguAreaName(currentLocation) && (
              <span className="block text-[12px] font-semibold text-slate-355 ml-4 leading-tight mt-0.5 truncate max-w-full">
                {getTeluguAreaName(currentLocation)}
              </span>
            )}
          </div>
        </div>

        {/* Language & Cart */}
        <div className="flex items-center gap-3.5 shrink-0 ml-2">
          {/* Language Selector — opens a dropdown of supported languages */}
          <LanguagePicker
            renderTrigger={({ toggle, open }) => (
              <button
                onClick={toggle}
                title="Change language"
                className="flex flex-col items-center justify-center text-white bg-transparent border-0 p-0 cursor-pointer hover:opacity-80"
              >
                <div className={cn(
                  "w-8 h-8 rounded-lg flex items-center justify-center border transition-colors",
                  open || language !== "en" ? "bg-[#A3E635] border-[#A3E635] text-[#042A0F]" : "bg-white/10 border-white/20"
                )}>
                  <Languages size={18} />
                </div>
                <span className="text-[11px] font-black text-slate-300 mt-1">
                  {LANGUAGES.find((l) => l.code === language)?.code.toUpperCase() || "EN"}
                </span>
              </button>
            )}
          />

          {/* Cart with badge */}
          <button 
            onClick={() => navigate("/checkout")}
            className="flex flex-col items-center justify-center text-white bg-transparent border-0 p-0 cursor-pointer hover:opacity-80 relative"
          >
            <div className="w-8 h-8 rounded-lg bg-white/10 flex items-center justify-center border border-white/20 relative">
              <ShoppingCart size={18} />
              {cartCount > 0 && (
                <span className="absolute -top-1.5 -right-1.5 bg-red-600 text-white text-[11px] font-black rounded-full h-4 w-4 flex items-center justify-center border border-[#042A0F]">
                  {cartCount}
                </span>
              )}
            </div>
            <span className="text-[11px] font-black text-slate-300 mt-1">కార్ట్</span>
          </button>
        </div>

        {/* Animated Brand Bike Logo Overlay */}
        {showBikeAnimation && (
          <motion.div
            initial={{ left: "10px", opacity: 0 }}
            animate={{ 
              left: "calc(100% - 70px)", 
              opacity: [0, 1, 1, 0] 
            }}
            transition={{ 
              duration: 3, 
              ease: "easeInOut",
              times: [0, 0.1, 0.9, 1]
            }}
            onAnimationComplete={() => setShowBikeAnimation(false)}
            className="absolute top-1/2 -translate-y-1/2 z-50 pointer-events-none w-14 h-14"
          >
            <Lottie 
              animationData={deliveryRiding} 
              loop={true} 
              className="w-full h-full"
            />
          </motion.div>
        )}
      </div>

      {/* 2. Search Bar */}
      <div className="mx-4 my-2.5 relative flex items-center bg-[#021f0b] rounded-full border border-[#0d4f1c] px-3.5 py-2">
        {isSearchView ? (
          <button 
            onClick={() => {
              setIsSearchView(false);
              setSearchQuery("");
            }}
            className="text-slate-400 mr-2 bg-transparent border-0 cursor-pointer hover:text-white flex items-center justify-center font-bold"
          >
            ←
          </button>
        ) : (
          <Search className="w-4.5 h-4.5 text-slate-400 mr-2" />
        )}
        <input 
          type="text" 
          placeholder={searchPlaceholder} 
          className="bg-transparent border-none outline-none text-white text-[12.5px] font-bold w-full placeholder-slate-400"
          value={isSearchView ? searchQuery : ""}
          onChange={(e) => setSearchQuery(e.target.value)}
          onClick={() => {
            if (!isSearchView) {
              setIsSearchView(true);
            }
          }}
          autoFocus={isSearchView}
        />
        {isSearchView && searchQuery ? (
          <button 
            onClick={() => setSearchQuery("")}
            className="text-slate-400 mr-2 bg-transparent border-0 cursor-pointer hover:text-white flex items-center justify-center font-bold"
          >
            ✕
          </button>
        ) : null}
        <button 
          onClick={handleVoiceSearch}
          className="w-7 h-7 rounded-full bg-[#A3E635] flex items-center justify-center text-[#042A0F] cursor-pointer hover:opacity-90 active:scale-95 transition-transform"
        >
          <Mic className="w-4 h-4 text-[#042A0F]" />
        </button>
      </div>

      {isSearchView ? (
        <div className="px-4 py-3 min-h-[50vh]">
          <h3 className="text-[14px] font-black text-[#A3E635] mb-4 uppercase tracking-wide">
            <Translated text="Search Results for" /> "{searchQuery || '...'}"
          </h3>

          {isSearchLoading ? (
            <div className="flex flex-col items-center justify-center py-12 gap-2">
                  <Translated as="span" text="Searching products and stores..." className="text-sm font-semibold text-slate-300" />
            </div>
          ) : (
            <div className="space-y-6">
              {/* 2. Products matching query */}
              {filteredProducts.length > 0 && (
                <div>
                  <Translated as="h4" text="Matching Products" className="text-[12px] font-bold text-slate-300 mb-2.5 uppercase" />
                  <div className="grid grid-cols-3 gap-2.5">
                    {/* Same card as the rest of the app: ADD to cart + opens product details */}
                    {filteredProducts.map((product) => (
                      <ProductCard key={product.id || product._id} product={product} compact={true} />
                    ))}
                  </div>
                </div>
              )}

              {/* 1. Stores matching query */}
              {filteredShops.length > 0 && (
                <div>
                  <Translated as="h4" text="Matching Stores" className="text-[12px] font-bold text-slate-300 mb-2.5 uppercase" />
                  <div className="grid grid-cols-2 gap-3">
                    {filteredShops.map((shop, idx) => (
                      <div 
                        key={idx}
                        onClick={() => navigate(`/shops/${shop._id || shop.id}`)}
                        className="bg-white rounded-2xl overflow-hidden shadow-md cursor-pointer active:scale-95 transition-transform p-2 flex flex-col justify-between leading-none"
                      >
                        <div className="w-full h-24 rounded-xl overflow-hidden mb-2">
                          <img src={applyCloudinaryTransform(shop.shopLogo || shop.shopBanner)} alt={shop.shopName} className="w-full h-full object-cover" />
                        </div>
                        <div>
                          <Translated as="h5" text={shop.shopName} className="text-[12.5px] font-black text-slate-800 line-clamp-1" />
                          <Translated as="p" text={shop.locality || "Aswapuram"} className="text-[11px] font-bold text-slate-500 line-clamp-1 mt-1" />
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* 0. Categories matching query */}
              {visibleCategories.length > 0 && (
                <div>
                  <Translated as="h4" text="Matching Categories" className="text-[12px] font-bold text-slate-300 mb-2.5 uppercase" />
                  <div className="flex gap-3 overflow-x-auto pb-1">
                    {visibleCategories.map((cat) => (
                      <button
                        key={cat.id}
                        onClick={() => navigate(`/category/${cat.id}`)}
                        className="flex flex-col items-center gap-1.5 shrink-0 w-[76px] active:scale-95 transition-transform"
                      >
                        <div className="w-16 h-16 rounded-2xl overflow-hidden bg-white shadow-md">
                          {cat.image && (
                            <img src={applyCloudinaryTransform(cat.image)} alt={cat.name} className="w-full h-full object-cover" />
                          )}
                        </div>
                        <Translated as="span" text={cat.name} className="text-[12px] font-black text-white text-center line-clamp-2 leading-tight" />
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {matchingCategories.length === 0 && filteredShops.length === 0 && filteredProducts.length === 0 && searchQuery.trim() !== "" && (
                <div className="flex flex-col items-center justify-center py-12 text-center">
                  <span className="text-3xl">🔍</span>
                  <Translated as="p" text="No products or stores found" className="text-sm font-black text-white mt-3" />
                  <Translated as="p" text="Try checking your spelling or searching for another term" className="text-xs text-slate-400 mt-1" />
                </div>
              )}
            </div>
          )}
        </div>
      ) : (
        <>
          {/* 3. Quick Categories Row */}
          <div className="flex justify-start md:justify-center gap-4 md:gap-8 items-start px-4 py-3 overflow-x-auto no-scrollbar">
            {quickCategoriesList.map((cat, idx) => (
              <div 
                key={idx} 
                onClick={() => navigate(cat.path)} 
                className="flex flex-col items-center gap-1.5 cursor-pointer shrink-0 min-w-[58px]"
              >
                <div className="w-[50px] h-[50px] rounded-[14px] bg-white flex items-center justify-center overflow-hidden border border-[#0d4f1c] shadow-sm transition-transform active:scale-95">
                  {cat.isMore ? (
                    <div className="grid grid-cols-2 gap-1 w-6 h-6">
                      <div className="w-2.5 h-2.5 bg-[#042A0F] rounded-sm" />
                      <div className="w-2.5 h-2.5 bg-[#042A0F] rounded-sm" />
                      <div className="w-2.5 h-2.5 bg-[#042A0F] rounded-sm" />
                      <div className="w-2.5 h-2.5 bg-[#042A0F] rounded-sm" />
                    </div>
                  ) : (
                    <img src={applyCloudinaryTransform(cat.image)} alt={cat.label} className="w-full h-full object-cover" />
                  )}
                </div>
                <div className="flex flex-col items-center leading-none text-center">
                  <Translated as="span" text={cat.label} className="text-[11.5px] font-black text-white" />
                </div>
              </div>
            ))}
          </div>

          {/* 4. Active Live Orders Widget / Promotion */}
          <div className="px-4 py-2" id="live-banner-section">
            <LiveBanner />
          </div>

          {/* 5. ATHREYA EXCLUSIVE PARTNERS (ప్రత్యేక భాగస్వాములు) */}
          {shops.length > 0 && (
            <div className="px-4 py-3" id="exclusive-partners">
              <div className="flex justify-between items-center mb-2.5">
                <h3 className="text-[12.5px] font-black text-[#A3E635] tracking-wide uppercase">
                  ATHREYA <Translated as="span" text="EXCLUSIVE PARTNERS" />
                </h3>
                <button onClick={() => navigate('/shops')} className="text-[12px] font-black text-[#A3E635] hover:underline">
                  <Translated text="See All" />
                </button>
              </div>
              <div className="flex gap-3 overflow-x-auto no-scrollbar pb-1">
                {partnerStores.map((store, idx) => (
                  <div 
                    key={idx} 
                    onClick={() => navigate(store.path)} 
                    className="w-[145px] shrink-0 bg-white rounded-2xl overflow-hidden shadow-md cursor-pointer active:scale-95 transition-transform flex flex-col"
                  >
                    <div className="w-full h-[95px] relative">
                      <img src={store.image} alt={store.name} className={`w-full h-full object-cover ${store.isOpen ? "" : "grayscale opacity-70"}`} />
                      <span
                        className={`absolute top-1.5 left-1.5 px-2 py-0.5 rounded-full text-[11px] font-black uppercase tracking-wide shadow ${
                          store.isOpen ? "bg-emerald-500 text-white" : "bg-red-600 text-white"
                        }`}
                      >
                        <Translated text={store.isOpen ? "Open" : "Closed"} />
                      </span>
                    </div>
                    <div className="p-2 flex flex-col justify-between flex-1 leading-none">
                      <div>
                        <Translated as="h4" text={store.name} className="text-[12px] font-black text-slate-800 line-clamp-1" />
                        {store.teluguName && (
                          <p className="text-[11px] font-bold text-slate-500 line-clamp-1 mt-0.5">{store.teluguName}</p>
                        )}
                      </div>
                      <div className="flex flex-col gap-1.5 mt-2 pt-1.5 border-t border-slate-100">
                        <span className="text-[11px] font-black text-slate-700 flex items-center gap-0.5 whitespace-nowrap">
                          {store.rating} <span className="text-yellow-500 text-[10.5px]">★</span>
                        </span>
                        <span className="text-[11px] font-bold text-slate-500 whitespace-nowrap">
                          {store.time}
                        </span>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}


          {/* 8. Athreya Express services */}
          <ExpressServices onWhatsAppOrder={handleWhatsAppOrder} />

        </>
      )}

      {/* Voice Listening Overlay */}
      {isListening && (
        <div className="fixed inset-0 bg-black/85 backdrop-blur-md z-[600] flex flex-col items-center justify-center gap-6 text-white animate-in fade-in duration-300">
          <div className="w-24 h-24 rounded-full bg-[#A3E635] flex items-center justify-center animate-pulse shadow-[0_0_30px_rgba(163,230,53,0.5)]">
            <Mic className="w-10 h-10 text-[#042A0F]" />
          </div>
          <div className="flex flex-col items-center gap-1.5 text-center">
            <h3 className="text-lg font-black text-[#A3E635] uppercase tracking-wide">Listening...</h3>
            <p className="text-xs text-slate-300 font-bold px-6">Speak now to search products or stores</p>
          </div>
          {searchQuery && (
            <div className="bg-white/10 px-4 py-2.5 rounded-2xl border border-white/20 max-w-[80%] text-center">
              <span className="text-sm font-semibold italic text-[#A3E635]">"{searchQuery}"</span>
            </div>
          )}
          <button 
            onClick={() => setIsListening(false)}
            className="mt-4 px-6 py-2 bg-red-600/20 hover:bg-red-600/30 text-red-500 rounded-full border border-red-500/30 text-xs font-black uppercase active:scale-95 transition-transform"
          >
            Cancel
          </button>
        </div>
      )}

      {/* Drawer selector for location confirmation */}
      <LocationDrawer 
        isOpen={isLocationOpen} 
        onClose={() => setIsLocationOpen(false)} 
      />
    </div>
  );
};

export default Home;
