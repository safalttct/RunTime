import { ChangeDetectionStrategy, Component, OnInit, inject, signal } from '@angular/core';
import {
  AbstractControl,
  FormBuilder,
  ReactiveFormsModule,
  ValidationErrors,
  Validators,
} from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import {
  LucideCircleExclamationPoint,
  LucideEye,
  LucideEyeOff,
  LucideLoaderCircle,
  LucideRefreshCw,
} from '@lucide/angular';
import { AuthService } from '../../core/auth/auth.service';
import { AuthLayout } from '../../shared/layout/auth-layout';
import { BrandLogo } from '../../shared/ui/brand-logo';
import { ButtonDirective } from '../../shared/ui/button.directive';
import { FieldDirective } from '../../shared/ui/field.directive';
import { GlassCard } from '../../shared/ui/glass-card';

function emailValidator(control: AbstractControl): ValidationErrors | null {
  const value = String(control.value ?? '').trim();
  if (!value) {
    return { required: true };
  }
  const valid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
  return valid ? null : { email: true };
}

@Component({
  selector: 'app-signup',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    ReactiveFormsModule,
    RouterLink,
    AuthLayout,
    BrandLogo,
    ButtonDirective,
    FieldDirective,
    GlassCard,
    LucideCircleExclamationPoint,
    LucideEye,
    LucideEyeOff,
    LucideLoaderCircle,
    LucideRefreshCw,
  ],
  templateUrl: './signup.html',
})
export class SignupPage implements OnInit {
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly fb = inject(FormBuilder);

  protected readonly submitting = signal(false);
  protected readonly showPassword = signal(false);
  protected readonly formError = signal<string | null>(null);
  protected readonly captchaPrompt = signal('Loading captcha…');
  protected readonly captchaToken = signal<string | null>(null);
  protected readonly oauth = this.auth.oauth;

  protected readonly form = this.fb.nonNullable.group({
    displayName: [''],
    email: ['', [Validators.required, emailValidator]],
    password: ['', [Validators.required, Validators.minLength(6)]],
    captchaAnswer: ['', [Validators.required]],
  });

  async ngOnInit(): Promise<void> {
    await this.auth.refreshOAuthAvailability();
    await this.reloadCaptcha();
  }

  protected togglePassword(): void {
    this.showPassword.update((value) => !value);
  }

  protected async reloadCaptcha(): Promise<void> {
    const challenge = await this.auth.fetchCaptchaChallenge();
    if ('error' in challenge) {
      this.captchaPrompt.set(challenge.error);
      this.captchaToken.set(null);
      return;
    }
    this.captchaPrompt.set(challenge.prompt);
    this.captchaToken.set(challenge.token);
    this.form.controls.captchaAnswer.reset('');
  }

  protected emailError(): string | null {
    const control = this.form.controls.email;
    if (!control.touched && !control.dirty) {
      return null;
    }
    if (control.hasError('required')) {
      return 'Enter your email.';
    }
    if (control.hasError('email')) {
      return 'Enter a valid email address.';
    }
    return null;
  }

  protected passwordError(): string | null {
    const control = this.form.controls.password;
    if (!control.touched && !control.dirty) {
      return null;
    }
    if (control.hasError('required')) {
      return 'Enter a password.';
    }
    if (control.hasError('minlength')) {
      return 'Password must be at least 6 characters.';
    }
    return null;
  }

  protected captchaError(): string | null {
    const control = this.form.controls.captchaAnswer;
    if (!control.touched && !control.dirty) {
      return null;
    }
    return control.hasError('required') ? 'Answer the captcha to continue.' : null;
  }

  protected async onSubmit(): Promise<void> {
    this.formError.set(null);
    this.form.markAllAsTouched();

    if (this.form.invalid || this.submitting()) {
      return;
    }

    const token = this.captchaToken();
    if (!token) {
      this.formError.set('Captcha is not ready. Refresh and try again.');
      await this.reloadCaptcha();
      return;
    }

    this.submitting.set(true);
    const { email, password, displayName, captchaAnswer } = this.form.getRawValue();

    const { error } = await this.auth.signUpWithCaptcha({
      email: email.trim(),
      password,
      displayName: displayName.trim() || undefined,
      captchaToken: token,
      captchaAnswer: captchaAnswer.trim(),
    });
    this.submitting.set(false);

    if (error) {
      this.formError.set(error);
      await this.reloadCaptcha();
      return;
    }

    const membership = await this.auth.refreshMembership();
    await this.router.navigateByUrl(this.auth.homePathForRole(membership?.role));
  }

  protected async oauthSignIn(provider: 'google' | 'github'): Promise<void> {
    this.formError.set(null);
    const { error } = await this.auth.signInWithOAuth(provider);
    if (error) {
      this.formError.set(error.message || 'OAuth sign-in failed.');
    }
  }
}
