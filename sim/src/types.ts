export interface PriceTick {
  timestamp: string;
  SOL: number;
  GOLD: number;
}

export interface TokenInfo {
  symbol: "USDC" | "mSOL" | "mGOLD";
  mint: string;
  decimals: number;
  arbAta: string;
}

export interface PoolConfig {
  name: "mSOL/USDC" | "mGOLD/USDC";
  baseSymbol: "mSOL" | "mGOLD";
  quoteSymbol: "USDC";
  ammConfig: string;
  authority: string;
  poolState: string;
  lpMint: string;
  observationState: string;
  token0Mint: string;
  token1Mint: string;
  token0Vault: string;
  token1Vault: string;
  baseIsToken0: boolean;
}

export interface SimState {
  rpcUrl: string;
  createdAt: string;
  adminPubkey: string;
  arbBotPubkey: string;
  tokens: Record<"USDC" | "mSOL" | "mGOLD", TokenInfo>;
  pools: Record<"mSOL/USDC" | "mGOLD/USDC", PoolConfig>;
}
