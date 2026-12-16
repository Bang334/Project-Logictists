import { AuthService } from './auth.service';
import { AuthRequest } from './access';
import { LoginDto } from './login.dto';
export declare class AuthController {
    private readonly auth;
    constructor(auth: AuthService);
    login(body: LoginDto, ip: string): Promise<{
        accessToken: string;
        expiresAt: string;
        user: {
            id: string;
            username: string;
            fullName: string;
            role: import(".prisma/client").$Enums.Role | undefined;
            branchId: string | null | undefined;
            locationId: string | null | undefined;
            phone: string | null | undefined;
            email: string | null | undefined;
            grants: import("./access").AccessGrant[];
            branches: {
                id: string;
                name: string;
                code: string;
            }[];
            companyScope: boolean;
            permissions: string[];
        };
    }>;
    profile(req: AuthRequest): Promise<{
        id: string;
        username: string;
        fullName: string;
        role: import(".prisma/client").$Enums.Role | undefined;
        branchId: string | null | undefined;
        locationId: string | null | undefined;
        phone: string | null | undefined;
        email: string | null | undefined;
        grants: import("./access").AccessGrant[];
        branches: {
            id: string;
            name: string;
            code: string;
        }[];
        companyScope: boolean;
        permissions: string[];
    }>;
    refresh(req: AuthRequest): Promise<{
        accessToken: string;
        expiresAt: string;
        user: {
            id: string;
            username: string;
            fullName: string;
            role: import(".prisma/client").$Enums.Role | undefined;
            branchId: string | null | undefined;
            locationId: string | null | undefined;
            phone: string | null | undefined;
            email: string | null | undefined;
            grants: import("./access").AccessGrant[];
            branches: {
                id: string;
                name: string;
                code: string;
            }[];
            companyScope: boolean;
            permissions: string[];
        };
    }>;
    logout(req: AuthRequest): Promise<{
        loggedOut: boolean;
    }>;
}
