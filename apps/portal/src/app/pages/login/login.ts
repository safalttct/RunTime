import { ChangeDetectionStrategy, Component, OnInit, inject, signal } from '@angular/core';
import {
  AbstractControl,
  FormBuilder,
  ReactiveFormsModule,
  ValidationErrors,
  Validators,
} from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { safeReturnUrl } from '../../core/auth/return-url';
import {
  LucideCircleExclamationPoint,
  LucideEye,
  LucideEyeOff,
  LucideLoaderCircle,
  LucideLock,
  LucideMail,
} from '@lucide/angular';
import { AuthService } from '../../core/auth/auth.service';
import { AuthLayout } from '../../shared/layout/auth-layout';
import { ButtonDirective } from '../../shared/ui/button.directive';
import { FieldDirective } from '../../shared/ui/field.directive';
import { GlassCard } from '../../shared/ui/glass-card';
import { BrandLogo } from '../../shared/ui/brand-logo';

function emailValidator(control: AbstractControl): ValidationErrors | null {
  const value = String(control.value ?? '').trim();
  if (!value) {
    return { required: true };
  }
  const valid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
  return valid ? null : { email: true };
}

@Component({
  selector: 'app-login',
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
    LucideLock,
    LucideMail,
  ],
  templateUrl: './login.html',
})
export class LoginPage implements OnInit {
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly fb = inject(FormBuilder);

  protected readonly submitting = signal(false);
  protected readonly showPassword = signal(false);
  protected readonly formError = signal<string | null>(null);
  protected readonly oauth = this.auth.oauth;

  protected readonly form = this.fb.nonNullable.group({
    email: ['', [Validators.required, emailValidator]],
    password: ['', [Validators.required, Validators.minLength(6)]],
  });

  async ngOnInit(): Promise<void> {
    await this.auth.refreshOAuthAvailability();
  }

  protected togglePassword(): void {
    this.showPassword.update((value) => !value);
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
      return 'Enter your password.';
    }
    if (control.hasError('minlength')) {
      return 'Password must be at least 6 characters.';
    }
    return null;
  }

  protected async onSubmit(): Promise<void> {
    this.formError.set(null);
    this.form.markAllAsTouched();

    if (this.form.invalid || this.submitting()) {
      return;
    }

    this.submitting.set(true);
    const { email, password } = this.form.getRawValue();
    const { error } = await this.auth.signIn(email.trim(), password);
    this.submitting.set(false);

    if (error) {
      this.formError.set('Sign-in failed. Check your email and password, then try again.');
      return;
    }

    const membership = await this.auth.refreshMembership();
    const returnUrl = safeReturnUrl(this.route.snapshot.queryParamMap.get('returnUrl'));
    await this.router.navigateByUrl(returnUrl ?? this.auth.homePathForRole(membership?.role));
  }

  protected async oauthSignIn(provider: 'google' | 'github'): Promise<void> {
    this.formError.set(null);
    const { error } = await this.auth.signInWithOAuth(provider);
    if (error) {
      this.formError.set(error.message || 'OAuth sign-in failed.');
    }
  }
}
