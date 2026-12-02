import { ethers } from "ethers";
import { config, isProduction } from "../config";
import { AppError } from "../utils/errors";
import { blockCredAiAbi } from "./blockCredAiAbi";

export type JobRecord = {
    jobId: number;
    employer: string;
    employee: string;
    jobDetails: string;
    startDate: number;
    endDate: number;
    ipfsHash: string;
    tokenId: number;
};

const HARDHAT_PRIVATE_KEYS = new Set([
    "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
    "0x59c6995e998f97a5a004497e5da9362c4e5fe146d21f59001d11e02a02539dc"
]);

function getProvider() {
    return new ethers.JsonRpcProvider(config.rpcUrl);
}

function getContractAddress(): string {
    if (!ethers.isAddress(config.contractAddress)) {
        throw new AppError("BLOCKCRED_CONTRACT_ADDRESS is not configured.", 503);
    }

    return ethers.getAddress(config.contractAddress);
}

function getSigner() {
    if (!config.privateKey) {
        throw new AppError("PRIVATE_KEY is required to submit verifications.", 503);
    }

    if (isProduction && HARDHAT_PRIVATE_KEYS.has(config.privateKey.toLowerCase())) {
        throw new AppError("Production cannot use a default Hardhat private key.", 503);
    }

    return new ethers.Wallet(config.privateKey, getProvider());
}

function getReadContract() {
    return new ethers.Contract(getContractAddress(), blockCredAiAbi, getProvider());
}

function getWriteContract() {
    return new ethers.Contract(getContractAddress(), blockCredAiAbi, getSigner());
}

export function formatJobRecord(record: any): JobRecord {
    return {
        jobId: Number(record.jobId !== undefined ? record.jobId : record[0]),
        employer: String(record.employer || record[1] || ""),
        employee: String(record.employee || record[2] || ""),
        jobDetails: String(record.jobDetails || record[3] || ""),
        startDate: Number(record.startDate !== undefined ? record.startDate : record[4]),
        endDate: Number(record.endDate !== undefined ? record.endDate : record[5]),
        ipfsHash: String(record.ipfsHash || record[6] || ""),
        tokenId: Number(record.tokenId !== undefined ? record.tokenId : record[7])
    };
}

export function parseChainHistory(rawHistory: any): JobRecord[] {
    if (!rawHistory) return [];

    // In ethers v6, decodeFunctionResult wraps the tuple array return in an outer Result(1) array
    const rawList = (rawHistory.length === 1 && (Array.isArray(rawHistory[0]) || (typeof rawHistory[0] === "object" && rawHistory[0] !== null && "length" in rawHistory[0] && !("jobDetails" in rawHistory[0]))))
        ? rawHistory[0]
        : rawHistory;

    if (!rawList || !rawList.length) {
        return [];
    }

    const records: JobRecord[] = [];
    for (let i = 0; i < rawList.length; i++) {
        const item = rawList[i];
        if (item && (item.jobDetails !== undefined || item[3] !== undefined)) {
            const formatted = formatJobRecord(item);
            if (!isNaN(formatted.jobId)) {
                records.push(formatted);
            }
        }
    }

    return records;
}

export async function getEmployeeHistory(walletAddress: string): Promise<JobRecord[]> {
    try {
        const normalizedAddress = ethers.getAddress(walletAddress.trim());
        const contract = getReadContract();
        const rawHistory = await contract.getEmployeeHistory(normalizedAddress);
        return parseChainHistory(rawHistory);
    } catch (error) {
        console.error(`[Blockchain] Error fetching employee history for ${walletAddress}:`, error);
        return [];
    }
}

export async function submitVerification(
    _employerAddress: string | undefined,
    employeeAddress: string,
    jobDetails: string,
    startDate: number,
    endDate: number,
    ipfsHash: string
) {
    try {
        const normalizedEmployee = ethers.getAddress(employeeAddress.trim());
        const contract = getWriteContract();
        const tx = await contract.submitVerification(
            normalizedEmployee,
            jobDetails,
            startDate,
            endDate,
            ipfsHash
        );
        const receipt = await tx.wait();
        return receipt;
    } catch (error) {
        console.error("Error submitting verification:", error);
        throw error;
    }
}
