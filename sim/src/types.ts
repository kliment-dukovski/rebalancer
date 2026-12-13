export interface PriceTick {
  timestamp: string;
  SOL: number;
}

export interface TokenInfo {
  symbol: "USDC" | "WSOL";
  mint: string;
  decimals: number;
  arbAta: string;
}

export interface PoolConfig {
  name: "WSOL/USDC";
  baseSymbol: "WSOL";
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
  tokens: Record<"USDC" | "WSOL", TokenInfo>;
  pools: Record<"WSOL/USDC", PoolConfig>;
}
