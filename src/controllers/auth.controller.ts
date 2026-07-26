import { Request, Response } from "express";
import { UserService } from "../services/user.service";
import { ChangePasswordDto, CreateUserDTO, LoginUserDTO, MagicLinkRequestDto, MagicLinkVerifyDto, MfaChallengeDto, UpdateUserDto, VerifyMfaDto } from "../dtos/user.dto";
import { success } from "zod";
import { verifyCaptcha } from "../utils/captch.util";
import { UserRepository } from "../repositories/user.repository";
import { generateBackupCodes, generateMfaSecret, generateQrCodeDataUrl } from "../utils/mfa.util";
import { logActivity } from "../utils/activity-logger.util";
import { sanitizeUser } from "../utils/sanitize-user.util";



const userService = new UserService();
const userRepository = new UserRepository();

function getClientUserAgent(req: Request): string {
    return (req.headers['x-client-user-agent'] as string) || (req.headers['user-agent' ] as string)
}

export class AuthController {
    
    // Changed to Arrow Function to preserve 'this' context
    register = async (req: Request, res: Response) => {
        try {
            const parsedData = CreateUserDTO.safeParse(req.body);

            if (!parsedData.success) {
                return res.status(400).json({
                    success: false,
                    message: "Validation Error",
                    errors: parsedData.error.flatten().fieldErrors 
                });
            }

            const newUser = await userService.registerUser(parsedData.data);
            await logActivity(newUser._id?.toString(), "REGISTER_SUCCESS", req);

            return res.status(201).json({
                success: true,
                message: "User registered successfully",
                data: sanitizeUser(newUser)
            });

        } catch (error: any) {
            return res.status(error.statusCode || 500).json({
                success: false,
                message: error.message || "Internal Server Error"
            });
        }
    }

    // Changed to Arrow Function to preserve 'this' context
    login = async (req: Request, res: Response) => {
        try {
            const parsedData = LoginUserDTO.safeParse(req.body);
           

            if (!parsedData.success) {
                return res.status(400).json({
                    success: false,
                    message: "Validation Error",
                    errors: parsedData.error.flatten().fieldErrors
                });
            }

            // CAPTCHA is only required once the account looks under attack (3+ failed
            // attempts), checked before the password compare so it can't leak whether a
            // guessed password was correct.
            const existingUser = await userRepository.getUserbyEmail(parsedData.data.email);
            if (existingUser && (existingUser.failedLoginAttempts || 0) >= 3) {
                const captchaOk = await verifyCaptcha(parsedData.data.captchaToken);
                if (!captchaOk) {
                    return res.status(400).json({ success: false, captchaRequired: true, message: "Please complete the CAPTCHA" });
                }
            }

            // Enforces the 5-attempt lockout.
            const result = await userService.loginUser(parsedData.data, getClientUserAgent(req));

            if (result.mfaRequired) {
                await logActivity(existingUser?._id?.toString(), "LOGIN_MFA_REQUIRED", req);
                return res.status(200).json({
                    success: true,
                    mfaRequired: true,
                    mfaChallengeToken: result.mfaChallengeToken
                });
            }
            await logActivity(result.user._id.toString(), "LOGIN_SUCCESS", req);
            return res.status(200).json({
                success: true,
                message: "Login successful",
                accessToken: result.accessToken,
                refreshToken: result.refreshToken, 
                data: sanitizeUser(result.user)
            });

        } catch (error: any) {
            await logActivity(undefined, "LOGIN_FAILED", req, { email: req.body?.email, reason: error.message});
            return res.status(error.statusCode || 500).json({
                success: false,
                message: error.message || "Internal Server Error"
            });
        }
    }

    // Get User Profile
    getProfile = async (req: Request, res: Response) => {
        try {
            const userId = (req as any).user?.id;
            if (!userId) {
                return res.status(400).json({
                    success: false,
                    message: "User not found"
                });
            }
            const user = await userService.getUserById(userId);
            return res.status(200).json({
                success: true,
                data: sanitizeUser(user),
                message: "User Profile fetched successfully"
            });
        } catch (error: any) {
            return res.status(error.statusCode || 500).json({
                success: false,
                message: error.message || "Internal server error"
            });
        }
    }

    // Update User Profile
    updateProfile = async (req: Request, res: Response) => {
        try {
            const userId = (req as any).user?.id;
            if (!userId) {
                return res.status(400).json({
                    success: false,
                    message: "User Id Not found"
                });
            }
            const parsedData = UpdateUserDto.safeParse(req.body);
            if (!parsedData.success) {
                return res.status(400).json({
                    success: false,
                    message: "Validation Error",
                    errors: parsedData.error.flatten().fieldErrors
                });
            }
            if (req.file) {
                parsedData.data.profilePicture = req.file.filename;
            }
            const updatedUser = await userService.updateUser(userId, parsedData.data);
            return res.status(200).json({
                success: true,
                data: sanitizeUser(updatedUser),
                message: "User profile updated successfully"
            });
        } catch (error: any) {
            return res.status(error.statusCode || 500).json({
                success: false,
                message: error.message || "Internal Server Error"
            });
        }
    }

    exportProfileData = async (req: Request, res: Response) => {
    try {
        const userId = (req as any).user?.id;
        const user = await userService.getUserById(userId);
        const safeData = sanitizeUser(user);
        res.setHeader("Content-Disposition", 'attachment; filename="my-profile-data.json"');
        res.setHeader("Content-Type", "application/json");
        return res.status(200).send(JSON.stringify(safeData, null, 2));
    } catch (error: any) {
        return res.status(error.statusCode || 500).json({ success: false, message: error.message || "Internal Server Error" });
    }
}

importProfileData = async (req: Request, res: Response) => {
    try {
        const userId = (req as any).user?.id;
        const parsedData = UpdateUserDto.safeParse(req.body);
        if (!parsedData.success) {
            return res.status(400).json({ success: false, message: "Validation Error", errors: parsedData.error.flatten().fieldErrors });
        }
        const updatedUser = await userService.updateUser(userId, parsedData.data);
        return res.status(200).json({ success: true, data: sanitizeUser(updatedUser), message: "Profile imported successfully" });
    } catch (error: any) {
        return res.status(error.statusCode || 500).json({ success: false, message: error.message || "Internal Server Error" });
    }
}


     async sendResetPasswordEmail(req: Request, res: Response) {
        try {
            const email = req.body.email;
            const user = await userService.sendResetPasswordEmail(email);
            await logActivity(user._id.toString(), "PASSWORD_RESET_REQUESTED", req);
            return res.status(200).json(
                { success: true,
                    data: sanitizeUser(user),
                    message: "If the email is registered, a reset link has been sent." }
            );
        } catch (error: Error | any) {
            return res.status(error.statusCode ?? 500).json(
                { success: false, message: error.message || "Internal Server Error" }
            );
        }
    }

    


      async resetPassword(req: Request, res: Response) {
        try {
            const token = req.params.token;
            const { newPassword } = req.body;
            const user = await userService.resetPassword(token, newPassword); 
            await logActivity(user._id.toString(), "PASSWORD_RESET_COMPLETED", req); 
            
            return res.status(200).json(
                { success: true, message: "Password has been reset successfully." }
            );
        } catch (error: Error | any) {
            return res.status(error.statusCode ?? 500).json(
                { success: false, message: error.message || "Internal Server Error" }
            );
        }
    }

    changePassword = async (req: Request, res: Response)=>{
        try {
            const userId = (req as any).user?.id; 
            const parsed = ChangePasswordDto.safeParse(req.body);
            if (!parsed.success){
                return res.status(400).json({ success: false, message: "Validation Error", errors: parsed.error.flatten().fieldErrors});

            }
            await userService.changePassword(userId, parsed.data.currentPassword, parsed.data.newPassword);
            await logActivity(userId, "PASSWORD_CHANGED", req);
            return res.status(200).json({ success: true, message: "Password changed successfully"});

        } catch (error: any){
            return res.status(error.statusCode || 500).json({ success: false, message: error.message || "Internal Server error"});
        }
    }

   setupMfa = async (req: Request, res: Response) => {
    try {
        const userId = (req as any).user?.id;
        const user = await userService.getUserById(userId);
        const { secret, otpauthUrl } = generateMfaSecret(user.email);
        await userService.storeMfaSecretPending(userId, secret);
        const qr = await generateQrCodeDataUrl(otpauthUrl);
        return res.status(200).json({ success: true, data: { qrCode: qr } });
    } catch (error: any) {
        return res.status(error.statusCode || 500).json({ success: false, message: error.message || "Internal Server Error" });
    }
}

verifyMfaSetup = async (req: Request, res: Response) => {
    try {
        const userId = (req as any).user?.id;
        const parsed = VerifyMfaDto.safeParse(req.body);
        if (!parsed.success) {
            return res.status(400).json({ success: false, message: "Validation Error", errors: parsed.error.flatten().fieldErrors });
        }
        const ok = await userService.confirmMfaEnrollment(userId, parsed.data.token);
        if (!ok) return res.status(400).json({ success: false, message: "Invalid MFA code" });
        await logActivity(userId, "MFA_ENABLED", req);
        const backupCodes = generateBackupCodes();
        await userService.saveBackupCodes(userId, backupCodes);
        return res.status(200).json({ success: true, data: { backupCodes } });
    } catch (error: any) {
        return res.status(error.statusCode || 500).json({ success: false, message: error.message || "Internal Server Error" });
    }
}

mfaChallenge = async (req: Request, res: Response) => {
    try {
        const parsed = MfaChallengeDto.safeParse(req.body);
        if (!parsed.success) {
            return res.status(400).json({ success: false, message: "Validation Error", errors: parsed.error.flatten().fieldErrors });
        }
        const { accessToken, refreshToken, user } = await userService.verifyMfaChallenge(parsed.data.mfaChallengeToken, parsed.data.token, getClientUserAgent(req));
        return res.status(200).json({ success: true, message: "Login successful", accessToken, refreshToken, data:sanitizeUser(user) });
    } catch (error: any) {
        return res.status(error.statusCode || 500).json({ success: false, message: error.message || "Internal Server Error" });
    }
}


disableMfa = async (req: Request, res: Response) => {
    try {
        const userId = (req as any).user?.id;
        await userService.disableMfa(userId);
        await logActivity(userId, "MFA_DISABLED", req); 
        return res.status(200).json({ success: true, message: "MFA disabled" });
    } catch (error: any) {
        return res.status(error.statusCode || 500).json({ success: false, message: error.message || "Internal Server Error" });
    }
}



refresh = async (req: Request, res: Response) =>{
    try {
        const {refreshToken} = req.body; 
        if (!refreshToken) return res.status(400).json({ success: false, message : "Refesh Token required "});
        const {accessToken, refreshToken: newRefreshToken} = await userService.refreshAccessToken(refreshToken, getClientUserAgent(req));
        return res.status(200).json({ success: true, accessToken, refreshToken: newRefreshToken});

    }catch (error: any){
        return res.status(error.statusCode || 500).json({ success: false, message: error.message || "Internal server error"});
    }
}

logout = async (req: Request, res: Response) => {
    try {
        const { refreshToken} = req.body; 
        if (refreshToken) await userService.revokeRefreshToken(refreshToken);
        return res.status(200).json({ success: true, message: "Logged out"});

    } catch (error: any){
        return res.status(error.statusCode || 500).json({ success: false, message : error.message || "Internal server error"});
    }
}


requestMagicLink  = async (req: Request, res: Response) =>{
    try {
        const parsed = MagicLinkRequestDto.safeParse(req.body); 
        if (!parsed.success){
            return res.status(400).json({ success: false, message: "Validation Error", errors: parsed.error.flatten().fieldErrors});

        }

        await userService.sendMagicLink(parsed.data.email); 
        return res.status(200).json({ success: true, message: "If that email is registered, a login link has been sent."});
    } catch (error: any){
        return res.status(error.statusCode || 500).json({ success: false, message: error.message || "Internal server error"});
    }
}


magicLogin = async (req: Request, res: Response) =>{
    try {
        const parsed = MagicLinkVerifyDto.safeParse(req.body); 
        if (!parsed.success){
            return res.status(400).json({ success: false, message: "Validation Error", errors: parsed.error.flatten().fieldErrors});

        }
        const { accessToken, refreshToken, user} = await userService.verifyMagicLink(parsed.data.token);
        await logActivity(user._id.toString(), "MAGIC_LOGIN_SUCCESS", req);

        return res.status(200).json({ success: true, message: "Login successful", accessToken, refreshToken, data: sanitizeUser(user)});
    } catch (error: any){
        return res.status(error.statusCode || 500).json({ success: false, message: error.message || "Internal server error"});
    }
}

}