// Article row types shared by this feature's pages and components.

export interface AttributeAllowedValue {
  id: number;
  shortForm: string;
  fullForm: string;
}

export interface MasterAttribute {
  id: number;
  key: string;
  label: string;
  allowedValues: AttributeAllowedValue[];
}

export interface ApproverItem {
  /** Big Size copy only: base article id / its SAP article / base major category (segment + mandatory grid). */
  bigSizeId?: string | null;
  bigSizeGenericArticle?: string | null;
  bigSizeBaseMajCat?: string | null;
  bigSizeSizes?: string | null; // Big copy: comma-separated sizes of its price group
  id: string;
  imageUrl: string | null;
  /** FG Created tab: the image a replace swapped out (<article>_OLD.jpg). */
  oldImageUrl?: string | null;
  /** Back photo from SRM (front stays in imageUrl). */
  backImageUrl?: string | null;
  articleNumber: string | null;
  division: string | null;
  subDivision: string | null;
  majorCategory: string | null;
  vendorName: string | null;
  designNumber: string | null;
  approvalStatus: 'PENDING' | 'APPROVED' | 'REJECTED';
  fgCreatorApproved?: 'PENDING' | 'APPROVED';
  mcDescription?: string | null;
  // QUEUED / SENDING: FG variants of older articles held in the SAP quiet window (2026-11-30)
  sapSyncStatus: 'NOT_SYNCED' | 'PENDING' | 'SYNCED' | 'FAILED' | 'QUEUED' | 'SENDING';
  sapSyncMessage: string | null;
  displayError?: string | null; // plain-language SAP error (2026-12-16)
  sapArticleId: string | null;
  createdAt: string;
  updatedAt: string;
  userName: string | null;
  source?: string | null;
  rate: number | string | null;
  colour: string | null;
  fabricMainMvgr: string | null;
  pattern: string | null;
  fit: string | null;
  neck: string | null;
  sleeve: string | null;
  length: string | null;
  composition: string | null;
  wash: string | null;
  pptNumber: string | null;
  referenceArticleNumber: string | null;
  referenceArticleDescription: string | null;
  bodyArticle: string | null;
  bodyArticleDescription: string | null;
  fabricArticleNumber: string | null;
  fabricArticleDescription: string | null;
  vendorCode: string | null;
  mrp: number | string | null;
  mcCode: string | null;
  segment: string | null;
  season: string | null;
  hsnTaxCode: string | null;
  articleDescription: string | null;
  fashionGrid: string | null;
  year: string | null;
  yarn1: string | null;
  yarn2: string | null;
  weave: string | null;
  macroMvgr: string | null;
  mainMvgr: string | null;
  mFab2: string | null;
  finish: string | null;
  shade: string | null;
  weight: string | null;
  variantWeight: string | null;
  lycra: string | null;
  neckDetails: string | null;
  collar: string | null;
  placket: string | null;
  bottomFold: string | null;
  frontOpenStyle: string | null;
  pocketType: string | null;
  drawcord: string | null;
  button: string | null;
  zipper: string | null;
  zipColour: string | null;
  printType: string | null;
  printStyle: string | null;
  printPlacement: string | null;
  patches: string | null;
  patchesType: string | null;
  embroidery: string | null;
  embroideryType: string | null;
  fatherBelt: string | null;
  childBelt: string | null;
  fCount: string | null;
  fConstruction: string | null;
  fOunce: string | null;
  fWidth: string | null;
  fabDiv: string | null;
  fabVdr: string | null;
  sleeveFold: string | null;
  mSet: string | null;
  mNoOfSize: string | null;
  mNoOfClr: string | null;
  noOfPocket: string | null;
  extraPocket: string | null;
  dcShape: string | null;
  btnColour: string | null;
  collarStyle: string | null;
  htrfType: string | null;
  htrfStyle: string | null;
  embPlacement: string | null;
  ageGroup: string | null;
  articleFashionType: string | null;
  mvgrBrandVendor: string | null;
  impAtrbt2: string | null;
  buyingType?: string | null; // M_BUYING_TYPE (PLANNED / READY), DB only
  vendorFabricRate: number | string | null;
  valueAddCost: number | string | null;
  roughCmpCost: number | string | null;
  bodyConsumptionType: string | null;
  gsm: number | string | null;
  ratio: number | string | null;
  consumptionKg: number | string | null;
  consumptionMeter: number | string | null;
  preciseWidth: number | string | null;
  preciseGsm: number | string | null;
  preciseRatio: number | string | null;
  preciseConsumptionKg: number | string | null;
  preciseConsumptionMeter: number | string | null;
  /** CMP COST "AI SAM" (read-only), minutes per process from the Gemini extraction. */
  aiCmpCostCutting?: number | string | null;
  aiCmpCostStitching?: number | string | null;
  aiCmpCostIroning?: number | string | null;
  aiCmpCostFinishing?: number | string | null;
  /** FAB / BODY "AI result" column (read-only): AI value per card schema key, e.g. {"yarn_01":"C"}. */
  fgAiAttributes?: Record<string, string | null> | null;
  cuttingBgtPrVal: number | string | null;
  cuttingActPrVal: number | string | null;
  cuttingVendorPrVal: number | string | null;
  cuttingFinalPrVal: number | string | null;
  stitchingBgtPrVal: number | string | null;
  stitchingActPrVal: number | string | null;
  stitchingVendorPrVal: number | string | null;
  stitchingFinalPrVal: number | string | null;
  ironingBgtPrVal: number | string | null;
  ironingActPrVal: number | string | null;
  ironingVendorPrVal: number | string | null;
  ironingFinalPrVal: number | string | null;
  finishingBgtPrVal: number | string | null;
  finishingActPrVal: number | string | null;
  finishingVendorPrVal: number | string | null;
  finishingFinalPrVal: number | string | null;
  // CMP COST TOTAL row (sum of PR VAL per scenario, or a user override)
  totalBgtPrVal?: number | string | null;
  totalActPrVal?: number | string | null;
  totalVendorPrVal?: number | string | null;
  totalFinalPrVal?: number | string | null;
  isGeneric: boolean;
  genericArticleId: string | null;
  variantSize: string | null;
  variantColor: string | null;
  approvedBy?: number | null;
  approvedAt?: string | null;
  approver?: { name: string | null; email: string | null } | null;
  comboRole?: 'NONE' | 'PARENT' | 'CHILD';
  comboParentId?: string | null;
  comboChildOrder?: number | null;
  isMandatoryChild?: boolean;
}
