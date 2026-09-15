'use client';

import React, { useState, useEffect, useRef, useCallback } from 'react';
import type { Database } from '@/types/database';
import { 
  searchCustomers, 
  getCustomerByPhone, 
  recordBill, 
  getShopBillingCustomers,
  type CustomerWithOffer,
  type RecordBillInput 
} from '@/actions/billing';
import confetti from 'canvas-confetti';
import { 
  Phone, User, Calendar, CreditCard, Gift, Check, ArrowRight, 
  MessageCircle, Copy, CheckCircle2, Zap, X, Award, Sparkles, Printer, Bluetooth,
  RefreshCw
} from 'lucide-react';
import { formatINR, generateWhatsAppBillMessage, generateWhatsAppUrl } from '@/lib/utils';
import { formatPlainTextReceipt, printViaBluetooth, type ReceiptData } from '@/lib/thermal-printer';

type ShopRow = Database['public']['Tables']['shops']['Row'];
type OfferRow = Database['public']['Tables']['offers']['Row'];
type CustomerRow = Database['public']['Tables']['customers']['Row'];
type MatchedCustomerType = CustomerWithOffer;

interface BillingJob {
  id: string;
  shopId: string;
  phoneNumber: string;
  customerName?: string;
  billAmount?: number | null;
  appliedOffer?: string;
  nextVisitOffer?: string;
  claimedOfferId?: string;
  createdAt: number;
  retries: number;
}

interface BillingFormProps {
  shop: ShopRow;
  initialOffers: OfferRow[];
  initialCustomers?: CustomerWithOffer[];
}

export const BillingFormClient: React.FC<BillingFormProps> = ({ 
  shop, 
  initialOffers,
  initialCustomers = [],
}) => {
  const [phoneNumber, setPhoneNumber] = useState('');
  const [billAmount, setBillAmount] = useState('');
  const [customerName, setCustomerName] = useState('');
  const [selectedOffer, setSelectedOffer] = useState<string>(
    initialOffers.find(o => o.is_default)?.title || '10% Cashback on Next Visit'
  );

  const [matchedCustomer, setMatchedCustomer] = useState<MatchedCustomerType | null>(null);
  const [suggestions, setSuggestions] = useState<CustomerWithOffer[]>([]);
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [appliedOfferText, setAppliedOfferText] = useState<string>('');
  const [appliedOfferId, setAppliedOfferId] = useState<string | null>(null);
  const [isOfferDismissed, setIsOfferDismissed] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const isSubmittingRef = useRef(false);
  const [queueCount, setQueueCount] = useState(0);

  // Success / WhatsApp Modal
  const [completedDetails, setCompletedDetails] = useState<{
    phone: string;
    name: string;
    amount: number | null;
    discountApplied?: number;
    finalAmount?: number | null;
    nextOffer: string;
    visitNumber: number;
    rawText: string;
    waUrl: string;
  } | null>(null);
  const [copied, setCopied] = useState(false);
  const [isThermalModalOpen, setIsThermalModalOpen] = useState(false);
  const [isBtPrinting, setIsBtPrinting] = useState(false);
  const [btError, setBtError] = useState<string | null>(null);
  const [autoCloseSeconds, setAutoCloseSeconds] = useState(5);

  const getReceiptData = (): ReceiptData | null => {
    if (!completedDetails) return null;
    return {
      shopName: shop.name,
      shopAddress: shop.address,
      shopPhone: shop.phone,
      billId: `INV-${Date.now().toString().slice(-6)}`,
      customerPhone: completedDetails.phone,
      amount: completedDetails.amount || 0,
      discountApplied: completedDetails.discountApplied || 0,
      finalAmount: completedDetails.finalAmount ?? completedDetails.amount ?? 0,
      loyaltyOfferText: completedDetails.nextOffer || undefined,
      timestamp: new Date().toLocaleString('en-IN', { dateStyle: 'short', timeStyle: 'short' }),
    };
  };

  const handleBrowserPrint = () => {
    window.print();
  };

  const handleBluetoothPrint = async () => {
    const data = getReceiptData();
    if (!data) return;
    setIsBtPrinting(true);
    setBtError(null);
    const res = await printViaBluetooth(data);
    setIsBtPrinting(false);
    if (!res.success) {
      setBtError(res.error || 'Bluetooth printer connection failed.');
    } else {
      alert('Receipt sent to Bluetooth thermal printer successfully!');
    }
  };

  const [loadingCustomer, setLoadingCustomer] = useState(false);
  const latestPhoneQuery = useRef('');
  const phoneInputRef = useRef<HTMLInputElement>(null);
  const amountInputRef = useRef<HTMLInputElement>(null);
  const customerCacheRef = useRef<Map<string, CustomerWithOffer>>(new Map());
  const isDrainingRef = useRef(false);

  // Storage keys unique to this shop
  const CUSTOMERS_KEY = `dynish_customers_${shop.id}`;
  const QUEUE_KEY = `dynish_billing_queue_${shop.id}`;

  // Synchronous LocalStorage helper for zero-latency retrieval
  const getStoredCustomers = useCallback((): CustomerWithOffer[] => {
    if (typeof window === 'undefined') return [];
    try {
      const raw = localStorage.getItem(CUSTOMERS_KEY);
      return raw ? JSON.parse(raw) : [];
    } catch {
      return [];
    }
  }, [CUSTOMERS_KEY]);

  const persistCustomersToStorage = useCallback(() => {
    if (typeof window === 'undefined') return;
    try {
      const list = Array.from(customerCacheRef.current.values()).slice(0, 500);
      localStorage.setItem(CUSTOMERS_KEY, JSON.stringify(list));
    } catch {}
  }, [CUSTOMERS_KEY]);

  const getStoredQueue = useCallback((): BillingJob[] => {
    if (typeof window === 'undefined') return [];
    try {
      const raw = localStorage.getItem(QUEUE_KEY);
      return raw ? JSON.parse(raw) : [];
    } catch {
      return [];
    }
  }, [QUEUE_KEY]);

  const saveStoredQueue = useCallback((queue: BillingJob[]) => {
    if (typeof window === 'undefined') return;
    try {
      localStorage.setItem(QUEUE_KEY, JSON.stringify(queue));
      setQueueCount(queue.length);
    } catch {}
  }, [QUEUE_KEY]);

  // Background pipeline queue processor (non-blocking)
  const drainPipeline = useCallback(async () => {
    if (isDrainingRef.current) return;
    const queue = getStoredQueue();
    if (queue.length === 0) {
      setQueueCount(0);
      return;
    }

    isDrainingRef.current = true;
    setQueueCount(queue.length);

    try {
      const currentQueue = [...queue];
      while (currentQueue.length > 0) {
        const job = currentQueue[0];
        try {
          const res = await recordBill({
            shopId: job.shopId,
            phoneNumber: job.phoneNumber,
            customerName: job.customerName,
            billAmount: job.billAmount,
            appliedOffer: job.appliedOffer,
            claimedOfferId: job.claimedOfferId,
            nextVisitOffer: job.nextVisitOffer,
          });

          if (res.success) {
            currentQueue.shift();
            saveStoredQueue(currentQueue);
          } else {
            job.retries = (job.retries || 0) + 1;
            if (job.retries >= 5) {
              currentQueue.shift();
              saveStoredQueue(currentQueue);
            } else {
              saveStoredQueue(currentQueue);
              break;
            }
          }
        } catch {
          // Network failure or slow connection: keep in pipeline queue and stop draining
          break;
        }
      }
    } finally {
      isDrainingRef.current = false;
      const remaining = getStoredQueue();
      setQueueCount(remaining.length);
    }
  }, [getStoredQueue, saveStoredQueue]);

  useEffect(() => {
    phoneInputRef.current?.focus();

    // 1. Instantly populate memory cache from localStorage (0ms!)
    const stored = getStoredCustomers();
    if (stored && stored.length > 0) {
      stored.forEach((c) => {
        const digits = c.phone_number.replace(/\D/g, '').slice(-10);
        customerCacheRef.current.set(digits, c);
      });
    }

    // 2. Hydrate from server-prefetched initialCustomers if present
    if (initialCustomers && initialCustomers.length > 0) {
      initialCustomers.forEach((c) => {
        const digits = c.phone_number.replace(/\D/g, '').slice(-10);
        customerCacheRef.current.set(digits, c);
      });
      persistCustomersToStorage();
    }

    // 3. Silent background refresh to keep cache fresh without blocking UI
    getShopBillingCustomers(shop.id).then((fresh) => {
      if (fresh && fresh.length > 0) {
        fresh.forEach((c) => {
          const digits = c.phone_number.replace(/\D/g, '').slice(-10);
          customerCacheRef.current.set(digits, c);
        });
        persistCustomersToStorage();
      }
    }).catch(() => {});

    // 4. Check and drain any offline/background queued bills
    const initialQueue = getStoredQueue();
    setQueueCount(initialQueue.length);
    if (initialQueue.length > 0) {
      drainPipeline();
    }

    // 5. Retry pipeline immediately when network comes back online
    const handleOnline = () => {
      drainPipeline();
    };
    window.addEventListener('online', handleOnline);

    return () => {
      window.removeEventListener('online', handleOnline);
    };
  }, [shop.id, initialCustomers, getStoredCustomers, persistCustomersToStorage, getStoredQueue, drainPipeline]);

  const calculateDiscountBreakdown = (offerText: string | null | undefined, amount: number | null) => {
    if (!offerText || !amount || amount <= 0) return null;

    // 1. Check for explicit rupee discount first (e.g. ₹35 OFF earned from previous visit)
    const flatMatch = offerText.match(/(?:₹|rs\.?|flat\s*)(\d+)(?:\s*(?:off|\/-|\/|discount))?/i);
    if (flatMatch) {
      const flatDiscount = parseFloat(flatMatch[1]);
      if (!isNaN(flatDiscount) && flatDiscount > 0) {
        const discount = Math.min(amount, flatDiscount);
        const finalAmount = Math.max(0, amount - discount);
        return {
          type: 'flat' as const,
          percent: Math.round((discount / amount) * 100),
          discountRupees: discount,
          originalAmount: amount,
          finalAmount,
          summary: `₹${discount}/- discount applied on ₹${amount} (Net: ₹${finalAmount})`,
        };
      }
    }

    // 2. Check for percentage discount (e.g. 10% on current bill)
    const percentMatch = offerText.match(/(\d+(\.\d+)?)\s*%/);
    if (percentMatch) {
      const percent = parseFloat(percentMatch[1]);
      if (!isNaN(percent) && percent > 0) {
        const discount = Math.round((amount * percent) / 100);
        const finalAmount = Math.max(0, amount - discount);
        return {
          type: 'percentage' as const,
          percent,
          discountRupees: discount,
          originalAmount: amount,
          finalAmount,
          summary: `${percent}% on ₹${amount} is ₹${discount}/- discount (Net: ₹${finalAmount})`,
        };
      }
    }

    return null;
  };

  const billNum = billAmount ? parseFloat(billAmount) : 0;
  const discountInfo = calculateDiscountBreakdown(
    !isOfferDismissed && appliedOfferText ? appliedOfferText : null, 
    billNum
  );

  const availableReward = matchedCustomer?.availableLoyaltyDiscount || (
    matchedCustomer?.last_bill_amount && Number(matchedCustomer.last_bill_amount) > 0
      ? Math.round(Number(matchedCustomer.last_bill_amount) * 0.10)
      : null
  );

  const effectiveBillAmount = discountInfo ? discountInfo.finalAmount : billNum;
  const isTenPercentSelected = Boolean(selectedOffer) && (selectedOffer.includes('10%') || selectedOffer.toLowerCase().includes('cashback'));

  const handlePhoneChange = (val: string) => {
    const numeric = val.replace(/\D/g, '').slice(0, 10);
    setPhoneNumber(numeric);
    setIsOfferDismissed(false);
    latestPhoneQuery.current = numeric;

    if (numeric.length === 10) {
      setShowSuggestions(false);

      // Instant 0ms synchronous cache check
      const cached = customerCacheRef.current.get(numeric);
      if (cached) {
        setMatchedCustomer(cached);
        if (cached.name) setCustomerName(cached.name);
        const primaryOffer = cached.availableOffers?.[0];
        if (primaryOffer) {
          setAppliedOfferText(primaryOffer.title);
          setAppliedOfferId(primaryOffer.id);
        } else if (cached.lastOfferAwarded) {
          setAppliedOfferText(cached.lastOfferAwarded);
          setAppliedOfferId(null);
        } else {
          setAppliedOfferText('');
          setAppliedOfferId(null);
        }
        setLoadingCustomer(false);
        return;
      }

      // If not in local cache (new customer on another device), silently query server in background
      setLoadingCustomer(true);
      getCustomerByPhone(shop.id, numeric).then((existing) => {
        if (latestPhoneQuery.current === numeric) {
          setLoadingCustomer(false);
          if (existing) {
            customerCacheRef.current.set(numeric, existing);
            persistCustomersToStorage();
            setMatchedCustomer(existing);
            if (existing.name) setCustomerName(existing.name);
            const primaryOffer = existing.availableOffers?.[0];
            if (primaryOffer) {
              setAppliedOfferText(primaryOffer.title);
              setAppliedOfferId(primaryOffer.id);
            } else if (existing.lastOfferAwarded) {
              setAppliedOfferText(existing.lastOfferAwarded);
              setAppliedOfferId(null);
            } else {
              setAppliedOfferText('');
              setAppliedOfferId(null);
            }
          } else {
            setMatchedCustomer(null);
            setAppliedOfferText('');
            setAppliedOfferId(null);
          }
        }
      }).catch(() => {
        if (latestPhoneQuery.current === numeric) setLoadingCustomer(false);
      });
      return;
    }

    // Under 10 digits: Instant in-memory search in 0ms!
    setLoadingCustomer(false);
    setMatchedCustomer(null);
    setAppliedOfferText('');
    setAppliedOfferId(null);

    if (numeric.length >= 2) {
      const localMatches: CustomerWithOffer[] = [];
      const queryLower = numeric.toLowerCase();

      customerCacheRef.current.forEach((cust, digits) => {
        if (localMatches.length >= 8) return;
        const nameMatch = cust.name && cust.name.toLowerCase().includes(queryLower);
        const phoneMatch = digits.includes(numeric);

        if (phoneMatch || nameMatch) {
          localMatches.push(cust);
        }
      });

      // Sort: Numbers that start with query come first, then sorted by visit count
      localMatches.sort((a, b) => {
        const aDigits = a.phone_number.replace(/\D/g, '').slice(-10);
        const bDigits = b.phone_number.replace(/\D/g, '').slice(-10);
        const aStarts = aDigits.startsWith(numeric) ? 1 : 0;
        const bStarts = bDigits.startsWith(numeric) ? 1 : 0;
        if (aStarts !== bStarts) return bStarts - aStarts;
        return (b.visit_count || 0) - (a.visit_count || 0);
      });

      setSuggestions(localMatches);
      setShowSuggestions(localMatches.length > 0);
    } else {
      setShowSuggestions(false);
      setSuggestions([]);
    }
  };

  const handleSelectSuggestion = (cust: CustomerWithOffer) => {
    const cleanDigits = cust.phone_number.replace(/\D/g, '').slice(-10);
    setPhoneNumber(cleanDigits);
    setCustomerName(cust.name || '');
    setShowSuggestions(false);
    setMatchedCustomer(cust);
    const primaryOffer = cust.availableOffers?.[0];
    if (primaryOffer) {
      setAppliedOfferText(primaryOffer.title);
      setAppliedOfferId(primaryOffer.id);
    } else if (cust.lastOfferAwarded) {
      setAppliedOfferText(cust.lastOfferAwarded);
      setAppliedOfferId(null);
    } else {
      setAppliedOfferText('');
      setAppliedOfferId(null);
    }
    amountInputRef.current?.focus();
  };

  const handleSubmit = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (phoneNumber.length !== 10) return;

    // Concurrency Lock: prevent double-clicks or rapid successive requests
    if (isSubmittingRef.current || submitting) return;
    isSubmittingRef.current = true;
    setSubmitting(true);

    const rawAmountVal = billAmount ? parseFloat(billAmount) : null;
    const discountRupees = discountInfo ? discountInfo.discountRupees : 0;
    const finalAmountToRecord = discountInfo ? discountInfo.finalAmount : rawAmountVal;

    const currentVisitCount = matchedCustomer?.visit_count || 0;
    const nextVisitNumber = currentVisitCount + 1;

    // 1. Instantly calculate WhatsApp bill copy & URL client-side (0ms!)
    const waMessage = generateWhatsAppBillMessage({
      shopName: shop.name,
      shopAddress: shop.address,
      shopId: shop.id,
      shopSlug: (shop as any).slug || null,
      customerName: customerName.trim() || undefined,
      customerPhone: phoneNumber,
      billAmount: finalAmountToRecord,
      visitNumber: nextVisitNumber,
      nextOfferTitle: selectedOffer || undefined,
    });
    const waUrl = generateWhatsAppUrl(phoneNumber, waMessage);

    // 2. Optimistic local cache update immediately so next search is instant
    const remainingOffers = isOfferDismissed 
      ? (matchedCustomer?.availableOffers || [])
      : (matchedCustomer?.availableOffers || []).filter(
          o => o.id !== appliedOfferId && o.title !== appliedOfferText
        );

    const updatedCustomer: CustomerWithOffer = {
      ...(matchedCustomer || {
        id: `cust_${phoneNumber}`,
        shop_id: shop.id,
        phone_number: phoneNumber,
        first_seen_at: new Date().toISOString(),
        created_at: new Date().toISOString(),
      }),
      name: customerName.trim() || matchedCustomer?.name || null,
      visit_count: nextVisitNumber,
      last_visit_at: new Date().toISOString(),
      last_bill_amount: finalAmountToRecord,
      total_spent: ((matchedCustomer?.total_spent as number) || 0) + (finalAmountToRecord || 0),
      lastOfferAwarded: selectedOffer || null,
      availableOffers: remainingOffers,
    } as CustomerWithOffer;

    customerCacheRef.current.set(phoneNumber, updatedCustomer);
    persistCustomersToStorage();

    // 3. Synchronously launch WhatsApp in direct click handler (never blocked by popup blocker)
    window.open(waUrl, '_blank');

    confetti({
      particleCount: 65,
      spread: 70,
      origin: { y: 0.6 },
      colors: ['#D97706', '#F59E0B', '#10B981', '#241E1C'],
    });

    // 4. Instant UI confirmation modal (0ms latency!)
    setCompletedDetails({
      phone: phoneNumber,
      name: customerName.trim() || 'Guest',
      amount: rawAmountVal,
      discountApplied: discountRupees,
      finalAmount: finalAmountToRecord,
      nextOffer: selectedOffer || 'None (Sale Recorded Only)',
      visitNumber: nextVisitNumber,
      rawText: waMessage,
      waUrl,
    });

    // 5. Enqueue into background sync pipeline
    const jobPayload: RecordBillInput = {
      shopId: shop.id,
      phoneNumber,
      customerName: customerName.trim() || undefined,
      billAmount: finalAmountToRecord,
      appliedOffer: isOfferDismissed ? undefined : (appliedOfferText || undefined),
      claimedOfferId: isOfferDismissed ? undefined : (appliedOfferId || undefined),
      nextVisitOffer: selectedOffer || undefined,
    };

    const newJob: BillingJob = {
      ...jobPayload,
      id: `bill_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      createdAt: Date.now(),
      retries: 0,
    };

    const currentQueue = getStoredQueue();
    currentQueue.push(newJob);
    saveStoredQueue(currentQueue);

    // Release lock after submission completes
    setTimeout(() => {
      isSubmittingRef.current = false;
      setSubmitting(false);
    }, 600);

    // Asynchronously drain pipeline in background
    drainPipeline();
  };

  const handleReset = () => {
    isSubmittingRef.current = false;
    setSubmitting(false);
    setPhoneNumber('');
    setBillAmount('');
    setCustomerName('');
    setMatchedCustomer(null);
    setCompletedDetails(null);
    setShowSuggestions(false);
    setCopied(false);
    setAppliedOfferText('');
    setAppliedOfferId(null);
    setIsOfferDismissed(false);
    setTimeout(() => {
      phoneInputRef.current?.focus();
    }, 100);
  };

  // Auto-close confirmation modal within 5 seconds and return cleanly to billing page
  useEffect(() => {
    if (!completedDetails) {
      setAutoCloseSeconds(5);
      return;
    }

    setAutoCloseSeconds(5);
    const timer = setInterval(() => {
      setAutoCloseSeconds((prev) => {
        if (prev <= 1) {
          clearInterval(timer);
          handleReset();
          return 0;
        }
        return prev - 1;
      });
    }, 1000);

    return () => clearInterval(timer);
  }, [completedDetails]);

  return (
    <div className="max-w-xl mx-auto space-y-4">
      {/* Header */}
      <div className="flex items-center justify-between px-1">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="font-sans text-2xl sm:text-3xl font-extrabold text-espresso-950 tracking-tight">
              Billing
            </h1>
            {queueCount > 0 ? (
              <span className="inline-flex items-center gap-1 text-[10px] font-bold text-amber-800 bg-amber-50 px-2 py-0.5 rounded-full border border-amber-300 animate-pulse">
                <RefreshCw className="w-2.5 h-2.5 animate-spin text-amber-600" />
                <span>Syncing {queueCount} in background...</span>
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 text-[10px] font-bold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-full border border-emerald-200">
                <Zap className="w-2.5 h-2.5 text-amber-500 fill-amber-500" />
                <span>Zapp 0ms Fast</span>
              </span>
            )}
          </div>
          <p className="text-espresso-500 text-xs sm:text-sm mt-0.5 font-normal">
            Number first, then amount — instant 0ms billing
          </p>
        </div>

        <div className="text-right">
          <span className="text-[10px] font-bold text-espresso-400 uppercase tracking-wider block">Shop</span>
          <span className="font-sans font-bold text-espresso-900 text-xs sm:text-sm truncate max-w-[140px] inline-block">{shop.name}</span>
        </div>
      </div>

      {/* Main Billing Form Cards Stack */}
      <form onSubmit={handleSubmit} className="space-y-4 pb-28">
        
        {/* CARD 1: Customer Mobile Number */}
        <div className="rounded-3xl bg-white border border-[#EBE5DA] p-5 sm:p-6 shadow-sm relative">
          <div className="flex items-center justify-between mb-3">
            <label className="text-[11px] font-bold text-[#8C827A] uppercase tracking-wider">
              CUSTOMER MOBILE NUMBER
            </label>
            {phoneNumber.length === 10 && (
              <span className="text-emerald-700 font-bold text-xs flex items-center gap-1">
                <Check className="w-3.5 h-3.5 stroke-[3]" /> Verified
              </span>
            )}
          </div>

          <div className="relative flex items-center rounded-2xl bg-[#FAF7F2] border border-[#E8E2D8] px-4 py-3 focus-within:border-[#C27835] focus-within:bg-white focus-within:ring-2 focus-within:ring-[#C27835]/20 transition-all">
            <Phone className="w-5 h-5 text-[#8C827A] mr-3 shrink-0" />
            <input
              ref={phoneInputRef}
              type="tel"
              inputMode="numeric"
              maxLength={10}
              placeholder="98542 29199"
              value={phoneNumber}
              onChange={(e) => handlePhoneChange(e.target.value)}
              className="w-full bg-transparent font-sans font-bold text-2xl sm:text-3xl text-espresso-950 tracking-wider focus:outline-none placeholder:text-espresso-300 placeholder:font-normal"
              required
            />
            {phoneNumber && (
              <button
                type="button"
                onClick={() => {
                  setPhoneNumber('');
                  setMatchedCustomer(null);
                  phoneInputRef.current?.focus();
                }}
                className="text-espresso-400 hover:text-espresso-700 p-1 shrink-0 ml-2"
                title="Clear number"
              >
                <X className="w-5 h-5" />
              </button>
            )}
          </div>

          {/* Auto-suggestions dropdown */}
          {showSuggestions && suggestions.length > 0 && phoneNumber.length < 10 && (
            <div className="absolute top-full left-0 right-0 z-30 mt-2 bg-white rounded-2xl border border-ivory-300 shadow-xl overflow-hidden divide-y divide-ivory-100 animate-scale-in">
              <div className="p-2.5 bg-ivory-50 text-[11px] font-bold text-espresso-500 uppercase tracking-wider flex items-center justify-between">
                <span>Matching Customers ({suggestions.length})</span>
                <span>Tap to fill</span>
              </div>
              {suggestions.map((cust) => (
                <div
                  key={cust.id}
                  onClick={() => handleSelectSuggestion(cust)}
                  className="p-3 hover:bg-brand-50/50 cursor-pointer flex items-center justify-between transition-colors"
                >
                  <div className="flex items-center gap-2.5">
                    <div className="w-8 h-8 shrink-0 rounded-full bg-brand-100 text-brand-800 flex items-center justify-center font-bold text-xs ring-1 ring-brand-300/40">
                      {cust.name ? cust.name[0].toUpperCase() : <User className="w-3.5 h-3.5 shrink-0" />}
                    </div>
                    <div>
                      <div className="text-sm font-bold text-espresso-950">{cust.name || 'Valued Guest'}</div>
                      <div className="text-xs font-sans font-semibold text-espresso-500">+91 {cust.phone_number}</div>
                    </div>
                  </div>
                  <div className="text-right">
                    <span className="inline-block px-2 py-0.5 rounded-md text-[10px] font-bold bg-[#C27835]/10 text-[#C27835]">
                      {cust.visit_count} Visits
                    </span>
                    <div className="text-[11px] text-espresso-400 mt-0.5">
                      Last: {formatINR(cust.last_bill_amount)}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* CARD 2: Returning Customer Loyalty Snapshot */}
        {phoneNumber.length === 10 && (
          <div className="rounded-3xl bg-white border border-[#EBE5DA] p-5 sm:p-6 shadow-sm animate-slide-up space-y-3">
            <div className="flex items-start justify-between gap-3">
              <div className="flex-1 min-w-0">
                <input
                  type="text"
                  placeholder="Customer Name (optional)"
                  value={customerName}
                  onChange={(e) => setCustomerName(e.target.value)}
                  className="w-full bg-transparent font-sans font-bold text-xl sm:text-2xl text-espresso-950 border-b border-dashed border-espresso-300 focus:border-[#C27835] focus:outline-none placeholder:text-espresso-400 placeholder:font-normal placeholder:text-base"
                />
                <div className="text-xs text-espresso-500 mt-1 font-medium">
                  {matchedCustomer ? (
                    <>
                      Last visit {new Date(matchedCustomer.last_visit_at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}
                      {matchedCustomer.last_bill_amount ? ` · last bill ${formatINR(matchedCustomer.last_bill_amount)}` : ''}
                    </>
                  ) : (
                    'New First-Time Guest'
                  )}
                </div>
                {matchedCustomer && (
                  <div className="text-xs text-espresso-500 font-medium mt-0.5">
                    Lifetime spend {formatINR(matchedCustomer.total_spent)}
                  </div>
                )}
              </div>

              {/* Visit Pill Badge (Bronze) */}
              <span className="shrink-0 px-3.5 py-1 rounded-full text-xs font-bold bg-[#C27835] text-white shadow-xs">
                {matchedCustomer ? `${matchedCustomer.visit_count + 1}th Visit` : '1st Visit'}
              </span>
            </div>

            {/* Offer To Apply Now Banner / 10% Loyalty Reward */}
            {(availableReward || matchedCustomer?.lastOfferAwarded) && !isOfferDismissed && (
              <div className="mt-3 rounded-2xl bg-[#FDF8F3] border-2 border-[#C27835]/40 p-4 animate-scale-in">
                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-[10px] font-extrabold uppercase tracking-wider text-[#C27835] flex items-center gap-1.5">
                      <Sparkles className="w-3.5 h-3.5 fill-[#C27835]" />
                      <span>10% LOYALTY REWARD AVAILABLE</span>
                    </div>
                    <div className="font-sans font-bold text-base sm:text-lg text-espresso-950 truncate mt-0.5">
                      {availableReward ? `₹${availableReward} OFF on this visit` : matchedCustomer?.lastOfferAwarded}
                    </div>
                    <div className="text-xs text-espresso-500 mt-0.5">
                      {matchedCustomer?.last_bill_amount 
                        ? `10% reward earned from previous bill of ${formatINR(matchedCustomer.last_bill_amount)}`
                        : 'Special customer reward'}
                    </div>
                    {discountInfo && (
                      <div className="text-xs text-emerald-700 font-bold mt-1 flex items-center gap-1">
                        <Check className="w-3.5 h-3.5 stroke-[3]" />
                        <span>{discountInfo.summary}</span>
                      </div>
                    )}
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        if (appliedOfferText) {
                          setAppliedOfferText('');
                          setAppliedOfferId(null);
                        } else {
                          const primary = matchedCustomer?.availableOffers?.[0];
                          const offerStringToApply = primary
                            ? primary.title
                            : availableReward
                            ? `₹${availableReward} OFF (10% reward from previous bill ${formatINR(matchedCustomer?.last_bill_amount)})`
                            : (matchedCustomer?.lastOfferAwarded || '');
                          setAppliedOfferText(offerStringToApply);
                          setAppliedOfferId(primary?.id || null);
                        }
                      }}
                      className={`px-4 py-2 rounded-full text-xs font-bold transition-all shadow-xs ${
                        appliedOfferText
                          ? 'bg-[#C27835] text-white'
                          : 'bg-white border-2 border-[#C27835] text-[#C27835] hover:bg-[#C27835] hover:text-white'
                      }`}
                    >
                      {appliedOfferText ? 'Applied ✓' : availableReward ? `Apply ₹${availableReward}` : 'Apply'}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setIsOfferDismissed(true);
                        setAppliedOfferText('');
                        setAppliedOfferId(null);
                      }}
                      className="text-espresso-400 hover:text-espresso-700 p-1"
                      title="Dismiss offer"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                </div>

                {/* MULTI-OFFER SELECTOR PILLS */}
                {matchedCustomer?.availableOffers && matchedCustomer.availableOffers.length > 0 && (
                  <div className="mt-3 pt-3 border-t border-amber-200/60">
                    <div className="flex items-center justify-between mb-1.5">
                      <span className="text-[10px] font-bold text-espresso-600 uppercase tracking-wider">
                        Available Offers ({matchedCustomer.availableOffers.length}) — Tap to select:
                      </span>
                      <span className="text-[10px] text-amber-700 font-semibold">Active & Claimable</span>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          setAppliedOfferText('');
                          setAppliedOfferId(null);
                        }}
                        className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all flex items-center gap-1.5 ${
                          !appliedOfferText
                            ? 'bg-[#241E1C] text-white shadow-xs ring-2 ring-espresso-950/20'
                            : 'bg-white text-espresso-600 border border-amber-300 hover:bg-amber-50'
                        }`}
                      >
                        <span>🚫 Don't Apply Offer</span>
                      </button>
                      {matchedCustomer.availableOffers.map((off) => {
                        const isSelected = appliedOfferText === off.title || appliedOfferId === off.id;
                        return (
                          <button
                            key={off.id}
                            type="button"
                            onClick={() => {
                              setAppliedOfferText(off.title);
                              setAppliedOfferId(off.id);
                              setIsOfferDismissed(false);
                            }}
                            className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all flex items-center gap-1.5 ${
                              isSelected
                                ? 'bg-[#C27835] text-white shadow-xs ring-2 ring-[#C27835]/30'
                                : 'bg-white text-espresso-800 border border-amber-300 hover:bg-amber-50 hover:border-[#C27835]'
                            }`}
                          >
                            {isSelected ? <Check className="w-3 h-3 stroke-[3]" /> : <Gift className="w-3 h-3 text-[#C27835]" />}
                            <span>{off.title}</span>
                            {off.expiresAt && (
                              <span className={`text-[9px] px-1.5 py-0.5 rounded font-semibold ${
                                isSelected ? 'bg-black/20 text-white' : 'bg-rose-100 text-rose-800'
                              }`}>
                                Till {new Date(off.expiresAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}
                              </span>
                            )}
                            {off.isLatest && !off.expiresAt && (
                              <span className={`text-[9px] px-1.5 py-0.2 rounded font-semibold ${
                                isSelected ? 'bg-black/20 text-white' : 'bg-amber-100 text-amber-900'
                              }`}>
                                Latest
                              </span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            )}

            {isOfferDismissed && (availableReward || matchedCustomer?.lastOfferAwarded) && (
              <div className="mt-2.5 flex items-center justify-between text-xs text-espresso-600 bg-ivory-100 border border-ivory-200 px-3.5 py-2 rounded-xl animate-fade-in">
                <span>Offer skipped for this visit</span>
                <button
                  type="button"
                  onClick={() => setIsOfferDismissed(false)}
                  className="text-brand-700 font-bold hover:underline"
                >
                  Re-apply offer
                </button>
              </div>
            )}
          </div>
        )}

        {/* CARD 3: Bill Amount */}
        <div className="rounded-3xl bg-white border border-[#EBE5DA] p-5 sm:p-6 shadow-sm">
          <div className="flex items-center justify-between mb-3">
            <label className="text-[11px] font-bold text-[#8C827A] uppercase tracking-wider">
              BILL AMOUNT (optional)
            </label>
            {discountInfo && (
              <span className="text-xs font-bold text-emerald-700 bg-emerald-50 px-2.5 py-0.5 rounded-full border border-emerald-200">
                Offer Discount: ₹{discountInfo.discountRupees}
              </span>
            )}
          </div>

          <div className="relative flex items-center rounded-2xl bg-[#FAF7F2] border-2 border-[#C27835]/60 focus-within:border-[#C27835] focus-within:bg-white focus-within:ring-2 focus-within:ring-[#C27835]/20 px-4 py-3 transition-all">
            <span className="font-sans text-2xl sm:text-3xl text-espresso-400 select-none mr-2 font-bold">
              ₹
            </span>
            <input
              ref={amountInputRef}
              type="number"
              placeholder="0"
              value={billAmount}
              onChange={(e) => setBillAmount(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  if (phoneNumber.length === 10) {
                    handleSubmit(e);
                  }
                }
              }}
              className="w-full bg-transparent font-sans font-bold text-3xl sm:text-4xl text-espresso-950 focus:outline-none placeholder:text-espresso-300"
            />
          </div>
        </div>

        {/* CARD 4: Offer For Next Visit */}
        <div className="rounded-3xl bg-white border border-[#EBE5DA] p-5 sm:p-6 shadow-sm">
          <div className="flex items-center justify-between mb-3">
            <label className="text-[11px] font-bold text-[#8C827A] uppercase tracking-wider">
              OFFER FOR NEXT VISIT
            </label>
            {isTenPercentSelected && effectiveBillAmount > 0 && (
              <span className="text-xs font-bold text-[#C27835] bg-[#FDF8F3] px-2.5 py-0.5 rounded-full border border-[#F0E4D5]">
                Earns: ₹{Math.round(effectiveBillAmount * 0.10)} OFF
              </span>
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => setSelectedOffer('')}
              className={`px-4 py-2 rounded-full text-xs font-bold transition-all ${
                !selectedOffer
                  ? 'bg-[#241E1C] text-white shadow-xs ring-2 ring-espresso-950/20'
                  : 'bg-white border border-[#E8E2D8] text-espresso-600 hover:border-espresso-400 hover:bg-[#FAF7F2]'
              }`}
            >
              🚫 No Offer (Sale Only)
            </button>
            {initialOffers.map((off) => {
              const isSelected = selectedOffer === off.title;
              return (
                <button
                  key={off.id}
                  type="button"
                  onClick={() => setSelectedOffer(off.title)}
                  className={`px-4 py-2 rounded-full text-xs font-bold transition-all ${
                    isSelected
                      ? 'bg-[#241E1C] text-white shadow-xs'
                      : 'bg-white border border-[#E8E2D8] text-espresso-800 hover:border-[#C27835] hover:bg-[#FAF7F2]'
                  }`}
                >
                  {off.title}
                </button>
              );
            })}
          </div>

          {!selectedOffer && (
            <div className="mt-3.5 px-3.5 py-2.5 rounded-2xl bg-ivory-100 border border-ivory-200 flex items-center gap-2 text-xs text-espresso-700 animate-fade-in">
              <Check className="w-3.5 h-3.5 text-espresso-500 shrink-0" />
              <span>Recording sale only — no next-visit discount will be added to the customer receipt.</span>
            </div>
          )}

          {/* Dynamic 10% next-visit loyalty reward calculation preview */}
          {isTenPercentSelected && effectiveBillAmount > 0 && (
            <div className="mt-3.5 px-3.5 py-2.5 rounded-2xl bg-[#FDF8F3] border border-[#F0E4D5] flex items-center justify-between text-xs animate-fade-in">
              <div className="flex items-center gap-2 text-espresso-950 font-medium">
                <Sparkles className="w-3.5 h-3.5 text-[#C27835] fill-[#C27835]" />
                <span>Next-visit gift earned today:</span>
              </div>
              <span className="font-sans font-extrabold text-[#C27835] bg-white px-2.5 py-1 rounded-xl border border-[#F0E4D5] shadow-2xs">
                ₹{Math.round(effectiveBillAmount * 0.10)} OFF (10% of ₹{effectiveBillAmount.toLocaleString('en-IN')})
              </span>
            </div>
          )}
        </div>

        {/* In-Form Primary Action Button */}
        <div className="pt-2">
          <button
            type="submit"
            disabled={submitting || phoneNumber.length !== 10}
            className="w-full py-4 rounded-full bg-[#241E1C] hover:bg-[#342B28] text-white font-sans font-bold text-base shadow-lg hover:shadow-xl transition-all disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2 active:scale-[0.98]"
          >
            <Zap className="w-5 h-5 text-amber-400 fill-current" />
            <span>
              {submitting 
                ? 'Recording...' 
                : discountInfo && discountInfo.discountRupees > 0
                ? `Confirm Bill: ₹${discountInfo.finalAmount.toLocaleString('en-IN')} (₹${discountInfo.discountRupees} off) & Open WhatsApp`
                : billNum > 0 
                ? `Confirm Bill (₹${billNum.toLocaleString('en-IN')}) & Open WhatsApp` 
                : 'Record Bill & Open WhatsApp'}
            </span>
            <ArrowRight className="w-5 h-5 ml-1" />
          </button>
        </div>

      </form>

      {/* STICKY BOTTOM ACTION BAR (CASHIER ULTRA-FAST COUNTER UX) */}
      <div className="fixed bottom-14 sm:bottom-0 left-0 right-0 z-30 bg-white/95 backdrop-blur-md border-t border-[#E8E2D8] p-3 sm:p-4 shadow-2xl">
        <div className="max-w-xl mx-auto flex items-center gap-3">
          <button
            type="button"
            onClick={handleSubmit}
            disabled={submitting || phoneNumber.length !== 10}
            className={`w-full py-3.5 sm:py-4 px-6 rounded-full font-bold text-sm sm:text-base transition-all flex items-center justify-center gap-2.5 active:scale-[0.98] shadow-lg ${
              phoneNumber.length === 10
                ? 'bg-[#241E1C] hover:bg-[#342B28] text-white shadow-amber-500/10 cursor-pointer'
                : 'bg-ivory-200 text-espresso-400 cursor-not-allowed border border-ivory-300'
            }`}
          >
            <Zap className={`w-5 h-5 ${phoneNumber.length === 10 ? 'text-amber-400 fill-current' : 'text-espresso-400'}`} />
            <span>
              {submitting
                ? 'Recording Bill & Launching...'
                : phoneNumber.length === 10
                ? discountInfo && discountInfo.discountRupees > 0
                  ? `Confirm Bill: ₹${discountInfo.finalAmount.toLocaleString('en-IN')} (₹${discountInfo.discountRupees} off) & Open WhatsApp 💬`
                  : billNum > 0
                  ? `Confirm Bill (₹${billNum.toLocaleString('en-IN')}) & Open WhatsApp 💬`
                  : 'Record Bill & Open WhatsApp 💬'
                : 'Enter 10-Digit Mobile Number to Bill'}
            </span>
            {phoneNumber.length === 10 && <ArrowRight className="w-4 h-4 text-white shrink-0 ml-1" />}
          </button>
        </div>
      </div>

      {/* WHATSAPP CONFIRMATION MODAL WITH 5-SECOND AUTO-DISMISS */}
      {completedDetails && (
        <div 
          className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-espresso-950/80 backdrop-blur-sm animate-fade-in"
          onClick={handleReset}
        >
          <div 
            className="bg-white rounded-3xl w-full max-w-lg p-5 sm:p-7 shadow-2xl border border-ivory-200 relative animate-scale-in max-h-[90vh] overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Instant Close Button */}
            <button
              type="button"
              onClick={handleReset}
              className="absolute top-4 right-4 p-2 rounded-full text-espresso-400 hover:text-espresso-950 hover:bg-ivory-100 transition-colors"
              title="Close and return to counter"
            >
              <X className="w-5 h-5" />
            </button>

            {/* 5-Second Auto-Close Countdown Banner */}
            <div className="mb-4 bg-amber-50 border border-amber-200 rounded-2xl p-2.5 flex items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-2 text-espresso-950 font-semibold">
                <span className="w-5 h-5 rounded-full bg-amber-500 text-espresso-950 flex items-center justify-center font-bold text-[11px] font-sans shrink-0">
                  {autoCloseSeconds}
                </span>
                <span>Auto-closing in <strong>{autoCloseSeconds}s</strong> to return to billing page</span>
              </div>
              <button
                type="button"
                onClick={handleReset}
                className="text-[11px] font-bold text-[#C27835] hover:underline shrink-0"
              >
                Close Now &gt;
              </button>
            </div>

            {/* Animated Progress Bar */}
            <div className="w-full bg-ivory-200 h-1 rounded-full mb-4 overflow-hidden">
              <div 
                className="bg-amber-500 h-full transition-all duration-1000 ease-linear"
                style={{ width: `${(autoCloseSeconds / 5) * 100}%` }}
              />
            </div>

            <div className="w-14 h-14 mx-auto rounded-full bg-emerald-100 border-2 border-emerald-300 flex items-center justify-center text-emerald-700 mb-3 shadow-xs">
              <CheckCircle2 className="w-8 h-8" />
            </div>

            <h3 className="font-sans text-2xl font-extrabold text-center text-espresso-950 mb-1">
              Bill Recorded Successfully!
            </h3>
            <p className="text-center text-xs text-espresso-500 mb-4">
              Customer visit #{completedDetails.visitNumber} logged. Open WhatsApp to send receipt.
            </p>

            {/* Receipt Summary Box */}
            <div className="bg-ivory-50 rounded-2xl p-4 border border-ivory-200 mb-4 space-y-2 text-xs">
              <div className="flex justify-between">
                <span className="text-espresso-500">Customer:</span>
                <span className="font-bold text-espresso-950">+91 {completedDetails.phone} ({completedDetails.name})</span>
              </div>
              {completedDetails.discountApplied && completedDetails.discountApplied > 0 ? (
                <>
                  <div className="flex justify-between">
                    <span className="text-espresso-500">Gross Total:</span>
                    <span className="font-medium text-espresso-700 line-through">{formatINR(completedDetails.amount)}</span>
                  </div>
                  <div className="flex justify-between text-emerald-700 font-bold">
                    <span>Loyalty Reward Applied:</span>
                    <span>-{formatINR(completedDetails.discountApplied)}</span>
                  </div>
                  <div className="flex justify-between border-t border-ivory-200 pt-1.5">
                    <span className="font-bold text-espresso-900">Net Amount Paid:</span>
                    <span className="font-bold font-sans text-sm text-espresso-950">{formatINR(completedDetails.finalAmount)}</span>
                  </div>
                </>
              ) : (
                <div className="flex justify-between">
                  <span className="text-espresso-500">Bill Amount:</span>
                  <span className="font-bold font-sans text-sm text-espresso-950">{formatINR(completedDetails.amount)}</span>
                </div>
              )}
              <div className="flex justify-between border-t border-ivory-200 pt-1.5">
                <span className="text-espresso-500">Next-Visit Gift:</span>
                <span className="font-bold text-[#C27835]">{completedDetails.nextOffer}</span>
              </div>
            </div>

            {/* WhatsApp Message Preview */}
            <div className="bg-[#EFEAE2] p-4 rounded-2xl border border-[#D1C7BA] mb-5 font-sans text-xs text-espresso-900 whitespace-pre-line leading-relaxed relative">
              <div className="text-[10px] font-bold text-emerald-800 uppercase tracking-wider mb-2 flex items-center gap-1">
                <MessageCircle className="w-3.5 h-3.5 fill-current" />
                <span>Simulated WhatsApp Receipt:</span>
              </div>
              {completedDetails.rawText}
            </div>

            {/* Actions */}
            <div className="space-y-2">
              <a
                href={completedDetails.waUrl}
                target="_blank"
                rel="noopener noreferrer"
                onClick={handleReset}
                className="w-full py-3.5 rounded-xl bg-[#25D366] hover:bg-[#20bd5a] text-white font-bold text-sm shadow-md flex items-center justify-center gap-2 transition-transform active:scale-95"
              >
                <MessageCircle className="w-5 h-5 fill-current" />
                <span>Open WhatsApp & Send Receipt</span>
              </a>

              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setIsThermalModalOpen(true)}
                  className="py-2.5 rounded-xl bg-amber-500 hover:bg-amber-600 text-espresso-950 text-xs font-bold shadow-xs flex items-center justify-center gap-1.5 transition-transform active:scale-95"
                >
                  <Printer className="w-3.5 h-3.5" />
                  <span>Print Slip</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    navigator.clipboard.writeText(completedDetails.rawText);
                    setCopied(true);
                    setTimeout(() => setCopied(false), 2000);
                  }}
                  className="py-2.5 rounded-xl bg-ivory-100 hover:bg-ivory-200 text-espresso-800 text-xs font-semibold border border-ivory-300 flex items-center justify-center gap-1.5"
                >
                  <Copy className="w-3.5 h-3.5" />
                  <span>{copied ? 'Copied!' : 'Copy Text'}</span>
                </button>
              </div>

              <button
                type="button"
                onClick={handleReset}
                className="w-full py-3 rounded-xl bg-espresso-950 hover:bg-espresso-900 text-white text-xs font-bold shadow-sm transition-transform active:scale-95 flex items-center justify-center gap-1.5"
              >
                <span>Back to Billing Counter ({autoCloseSeconds}s) →</span>
              </button>
            </div>

          </div>
        </div>
      )}

      {/* THERMAL RECEIPT MODAL */}
      {isThermalModalOpen && completedDetails && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-espresso-950/85 backdrop-blur-sm animate-fade-in">
          <div className="bg-white rounded-3xl w-full max-w-sm p-5 sm:p-6 shadow-2xl border border-ivory-300 relative animate-scale-in max-h-[95vh] overflow-y-auto">
            <div className="flex items-center justify-between pb-3 mb-3 border-b border-ivory-200">
              <div className="flex items-center gap-2">
                <Printer className="w-5 h-5 text-brand-600" />
                <h3 className="font-sans font-bold text-lg text-espresso-950">Thermal Slip</h3>
              </div>
              <button 
                onClick={() => setIsThermalModalOpen(false)}
                className="p-1 rounded-lg text-espresso-400 hover:text-espresso-800"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Error banner if bluetooth fails */}
            {btError && (
              <div className="mb-3 p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs">
                {btError}
              </div>
            )}

            {/* Live Monospace Slip Preview */}
            <div 
              id="thermal-slip-print"
              className="bg-ivory-50 p-4 rounded-xl border border-dashed border-ivory-400 font-mono text-[11px] leading-tight text-espresso-950 whitespace-pre shadow-inner mb-4 overflow-x-auto"
            >
              {getReceiptData() ? formatPlainTextReceipt(getReceiptData()!, 32) : ''}
            </div>

            <div className="space-y-2">
              <button
                type="button"
                onClick={handleBrowserPrint}
                className="w-full py-3 rounded-xl bg-brand-500 hover:bg-brand-600 text-espresso-950 font-bold text-xs flex items-center justify-center gap-2 shadow-sm transition-transform active:scale-95"
              >
                <Printer className="w-4 h-4" />
                <span>Print via Browser (58mm / 80mm)</span>
              </button>

              <button
                type="button"
                onClick={handleBluetoothPrint}
                disabled={isBtPrinting}
                className="w-full py-2.5 rounded-xl bg-white hover:bg-ivory-50 text-indigo-700 border border-indigo-300 font-bold text-xs flex items-center justify-center gap-2 transition-transform active:scale-95 disabled:opacity-50"
              >
                <Bluetooth className={`w-4 h-4 ${isBtPrinting ? 'animate-pulse' : ''}`} />
                <span>{isBtPrinting ? 'Connecting Bluetooth...' : 'Pair & Print via Bluetooth'}</span>
              </button>

              <button
                type="button"
                onClick={() => setIsThermalModalOpen(false)}
                className="w-full py-2 text-center text-xs text-espresso-500 hover:text-espresso-800 font-medium"
              >
                Back to Counter
              </button>
            </div>
          </div>
        </div>
      )}

      {/* THERMAL PRINT STYLES */}
      <style jsx global>{`
        @media print {
          body * {
            visibility: hidden;
          }
          #thermal-slip-print, #thermal-slip-print * {
            visibility: visible;
          }
          #thermal-slip-print {
            position: fixed;
            left: 0;
            top: 0;
            width: 58mm;
            margin: 0;
            padding: 2mm;
            background: white !important;
            border: none !important;
            font-family: monospace !important;
            font-size: 11px !important;
            color: black !important;
          }
        }
      `}</style>

    </div>
  );
};
