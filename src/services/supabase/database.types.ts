
export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[]

export type Database = {
  
  "public": {
          Tables: {
            "account_handover": {
                  Row: {
                    "auth_user_id": string | null,"dependent_player_id": string,"expires_at": string,"guardian_user_id": string,"id": number,"responded_at": string | null,"revoked_at": string | null,"sent_at": string,"status": Database["public"]['Enums']["invitation_status"],"target_email": string,"token_hash": string
                  }
                  ComputedFields: never
                  Insert: {
                    "auth_user_id"?: string | null,"dependent_player_id": string,"expires_at": string,"guardian_user_id": string,"id"?: never,"responded_at"?: string | null,"revoked_at"?: string | null,"sent_at"?: string,"status"?: Database["public"]['Enums']["invitation_status"],"target_email": string,"token_hash": string
                  }
                  Update: {
                    "auth_user_id"?: string | null,"dependent_player_id"?: string,"expires_at"?: string,"guardian_user_id"?: string,"id"?: never,"responded_at"?: string | null,"revoked_at"?: string | null,"sent_at"?: string,"status"?: Database["public"]['Enums']["invitation_status"],"target_email"?: string,"token_hash"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "account_handover_dependent_player_id_fkey"
      columns: ["dependent_player_id"]
isOneToOne: false
      referencedRelation: "players"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "account_handover_guardian_user_id_fkey"
      columns: ["guardian_user_id"]
isOneToOne: false
      referencedRelation: "users"
      referencedColumns: ["id"]
    }
                  ]
                },"audit_logs": {
                  Row: {
                    "action": Database["public"]['Enums']["audit_action"],"changed_by": string | null,"context": string,"created_at": string,"id": number,"new_data": Json | null,"old_data": Json | null,"organization_id": string | null,"record_id": string,"table_name": string
                  }
                  ComputedFields: never
                  Insert: {
                    "action": Database["public"]['Enums']["audit_action"],"changed_by"?: string | null,"context"?: string,"created_at"?: string,"id"?: never,"new_data"?: Json | null,"old_data"?: Json | null,"organization_id"?: string | null,"record_id": string,"table_name": string
                  }
                  Update: {
                    "action"?: Database["public"]['Enums']["audit_action"],"changed_by"?: string | null,"context"?: string,"created_at"?: string,"id"?: never,"new_data"?: Json | null,"old_data"?: Json | null,"organization_id"?: string | null,"record_id"?: string,"table_name"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "audit_logs_changed_by_fkey"
      columns: ["changed_by"]
isOneToOne: false
      referencedRelation: "users"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "audit_logs_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    }
                  ]
                },"bug_reports": {
                  Row: {
                    "app_version": string | null,"created_at": string,"description": string,"details": string | null,"filed_at": string | null,"filing_error": string | null,"github_issue_number": number | null,"id": string,"path": string | null,"sentry_event_id": string | null,"user_agent": string | null,"user_id": string | null,"viewport": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "app_version"?: string | null,"created_at"?: string,"description": string,"details"?: string | null,"filed_at"?: string | null,"filing_error"?: string | null,"github_issue_number"?: number | null,"id"?: string,"path"?: string | null,"sentry_event_id"?: string | null,"user_agent"?: string | null,"user_id"?: string | null,"viewport"?: string | null
                  }
                  Update: {
                    "app_version"?: string | null,"created_at"?: string,"description"?: string,"details"?: string | null,"filed_at"?: string | null,"filing_error"?: string | null,"github_issue_number"?: number | null,"id"?: string,"path"?: string | null,"sentry_event_id"?: string | null,"user_agent"?: string | null,"user_id"?: string | null,"viewport"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "bug_reports_user_id_fkey"
      columns: ["user_id"]
isOneToOne: false
      referencedRelation: "users"
      referencedColumns: ["id"]
    }
                  ]
                },"chargebacks": {
                  Row: {
                    "amount_cents": number,"checkout_attempt_id": string,"chip_payment_id": string,"chip_purchase_id": string,"id": number,"opened_at": string,"payment_method": string | null,"resolved_at": string | null,"resolved_by": string | null,"reversal_chip_payment_id": string | null,"status": Database["public"]['Enums']["chargeback_status"],"tournament_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "amount_cents": number,"checkout_attempt_id": string,"chip_payment_id": string,"chip_purchase_id": string,"id"?: never,"opened_at"?: string,"payment_method"?: string | null,"resolved_at"?: string | null,"resolved_by"?: string | null,"reversal_chip_payment_id"?: string | null,"status"?: Database["public"]['Enums']["chargeback_status"],"tournament_id": string
                  }
                  Update: {
                    "amount_cents"?: number,"checkout_attempt_id"?: string,"chip_payment_id"?: string,"chip_purchase_id"?: string,"id"?: never,"opened_at"?: string,"payment_method"?: string | null,"resolved_at"?: string | null,"resolved_by"?: string | null,"reversal_chip_payment_id"?: string | null,"status"?: Database["public"]['Enums']["chargeback_status"],"tournament_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "chargebacks_checkout_attempt_id_fkey"
      columns: ["checkout_attempt_id"]
isOneToOne: false
      referencedRelation: "checkout_attempts"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "chargebacks_resolved_by_fkey"
      columns: ["resolved_by"]
isOneToOne: false
      referencedRelation: "users"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "chargebacks_tournament_id_fkey"
      columns: ["tournament_id"]
isOneToOne: false
      referencedRelation: "tournaments"
      referencedColumns: ["id"]
    }
                  ]
                },"checkout_attempts": {
                  Row: {
                    "checkout_url": string | null,"chip_purchase_id": string | null,"created_at": string,"currency": string,"due_at": string,"id": string,"paid_at": string | null,"payer_user_id": string | null,"payment_method": string | null,"status": Database["public"]['Enums']["payment_status"],"total_gross_cents": number,"tournament_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "checkout_url"?: string | null,"chip_purchase_id"?: string | null,"created_at"?: string,"currency"?: string,"due_at": string,"id"?: string,"paid_at"?: string | null,"payer_user_id"?: string | null,"payment_method"?: string | null,"status"?: Database["public"]['Enums']["payment_status"],"total_gross_cents": number,"tournament_id": string
                  }
                  Update: {
                    "checkout_url"?: string | null,"chip_purchase_id"?: string | null,"created_at"?: string,"currency"?: string,"due_at"?: string,"id"?: string,"paid_at"?: string | null,"payer_user_id"?: string | null,"payment_method"?: string | null,"status"?: Database["public"]['Enums']["payment_status"],"total_gross_cents"?: number,"tournament_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "checkout_attempts_payer_user_id_fkey"
      columns: ["payer_user_id"]
isOneToOne: false
      referencedRelation: "users"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "checkout_attempts_tournament_id_fkey"
      columns: ["tournament_id"]
isOneToOne: false
      referencedRelation: "tournaments"
      referencedColumns: ["id"]
    }
                  ]
                },"commission_rates": {
                  Row: {
                    "cancelled_at": string | null,"cancelled_by": string | null,"created_at": string,"created_by": string | null,"effective_at": string,"id": number,"min_cents": number,"plan": Database["public"]['Enums']["pricing_plan"],"rate": number
                  }
                  ComputedFields: never
                  Insert: {
                    "cancelled_at"?: string | null,"cancelled_by"?: string | null,"created_at"?: string,"created_by"?: string | null,"effective_at": string,"id"?: never,"min_cents": number,"plan": Database["public"]['Enums']["pricing_plan"],"rate": number
                  }
                  Update: {
                    "cancelled_at"?: string | null,"cancelled_by"?: string | null,"created_at"?: string,"created_by"?: string | null,"effective_at"?: string,"id"?: never,"min_cents"?: number,"plan"?: Database["public"]['Enums']["pricing_plan"],"rate"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "commission_rates_cancelled_by_fkey"
      columns: ["cancelled_by"]
isOneToOne: false
      referencedRelation: "users"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "commission_rates_created_by_fkey"
      columns: ["created_by"]
isOneToOne: false
      referencedRelation: "users"
      referencedColumns: ["id"]
    }
                  ]
                },"early_payout_requests": {
                  Row: {
                    "amount_cents": number,"id": number,"reason": string,"request_seq": number,"requested_at": string,"requested_by": string | null,"review_note": string | null,"reviewed_at": string | null,"reviewed_by": string | null,"status": Database["public"]['Enums']["approval_status"],"tournament_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "amount_cents": number,"id"?: never,"reason": string,"request_seq": number,"requested_at"?: string,"requested_by"?: string | null,"review_note"?: string | null,"reviewed_at"?: string | null,"reviewed_by"?: string | null,"status"?: Database["public"]['Enums']["approval_status"],"tournament_id": string
                  }
                  Update: {
                    "amount_cents"?: number,"id"?: never,"reason"?: string,"request_seq"?: number,"requested_at"?: string,"requested_by"?: string | null,"review_note"?: string | null,"reviewed_at"?: string | null,"reviewed_by"?: string | null,"status"?: Database["public"]['Enums']["approval_status"],"tournament_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "early_payout_requests_requested_by_fkey"
      columns: ["requested_by"]
isOneToOne: false
      referencedRelation: "users"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "early_payout_requests_reviewed_by_fkey"
      columns: ["reviewed_by"]
isOneToOne: false
      referencedRelation: "users"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "early_payout_requests_tournament_id_fkey"
      columns: ["tournament_id"]
isOneToOne: false
      referencedRelation: "tournaments"
      referencedColumns: ["id"]
    }
                  ]
                },"fide_players": {
                  Row: {
                    "created_at": string,"id": number,"name": string,"status": Database["public"]['Enums']["player_status"],"title": Database["public"]['Enums']["chess_title"] | null,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"id": number,"name": string,"status"?: Database["public"]['Enums']["player_status"],"title"?: Database["public"]['Enums']["chess_title"] | null,"updated_at"?: string
                  }
                  Update: {
                    "created_at"?: string,"id"?: number,"name"?: string,"status"?: Database["public"]['Enums']["player_status"],"title"?: Database["public"]['Enums']["chess_title"] | null,"updated_at"?: string
                  }
                  Relationships: [
                    
                  ]
                },"fide_ratings": {
                  Row: {
                    "blitz": number | null,"id": number,"month": string,"rapid": number | null,"standard": number | null,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "blitz"?: number | null,"id": number,"month": string,"rapid"?: number | null,"standard"?: number | null,"updated_at"?: string
                  }
                  Update: {
                    "blitz"?: number | null,"id"?: number,"month"?: string,"rapid"?: number | null,"standard"?: number | null,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "fide_ratings_id_fkey"
      columns: ["id"]
isOneToOne: false
      referencedRelation: "fide_players"
      referencedColumns: ["id"]
    }
                  ]
                },"guardianship_age_out_notices": {
                  Row: {
                    "guardianship_id": string,"sent_at": string,"stage": Database["public"]['Enums']["guardianship_age_out_stage"]
                  }
                  ComputedFields: never
                  Insert: {
                    "guardianship_id": string,"sent_at"?: string,"stage": Database["public"]['Enums']["guardianship_age_out_stage"]
                  }
                  Update: {
                    "guardianship_id"?: string,"sent_at"?: string,"stage"?: Database["public"]['Enums']["guardianship_age_out_stage"]
                  }
                  Relationships: [
                    {
      foreignKeyName: "guardianship_age_out_notices_guardianship_id_fkey"
      columns: ["guardianship_id"]
isOneToOne: false
      referencedRelation: "guardianships"
      referencedColumns: ["id"]
    }
                  ]
                },"guardianships": {
                  Row: {
                    "authorisation_method": Database["public"]['Enums']["guardianship_authorisation_method"] | null,"basis": Database["public"]['Enums']["guardianship_basis"],"created_at": string,"dependent_player_id": string,"guardian_user_id": string,"id": string,"relationship": Database["public"]['Enums']["guardianship_relationship"],"revoked_at": string | null,"status": Database["public"]['Enums']["guardianship_status"]
                  }
                  ComputedFields: never
                  Insert: {
                    "authorisation_method"?: Database["public"]['Enums']["guardianship_authorisation_method"] | null,"basis": Database["public"]['Enums']["guardianship_basis"],"created_at"?: string,"dependent_player_id": string,"guardian_user_id": string,"id"?: string,"relationship": Database["public"]['Enums']["guardianship_relationship"],"revoked_at"?: string | null,"status"?: Database["public"]['Enums']["guardianship_status"]
                  }
                  Update: {
                    "authorisation_method"?: Database["public"]['Enums']["guardianship_authorisation_method"] | null,"basis"?: Database["public"]['Enums']["guardianship_basis"],"created_at"?: string,"dependent_player_id"?: string,"guardian_user_id"?: string,"id"?: string,"relationship"?: Database["public"]['Enums']["guardianship_relationship"],"revoked_at"?: string | null,"status"?: Database["public"]['Enums']["guardianship_status"]
                  }
                  Relationships: [
                    {
      foreignKeyName: "guardianships_dependent_player_id_fkey"
      columns: ["dependent_player_id"]
isOneToOne: false
      referencedRelation: "players"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "guardianships_guardian_user_id_fkey"
      columns: ["guardian_user_id"]
isOneToOne: false
      referencedRelation: "users"
      referencedColumns: ["id"]
    }
                  ]
                },"helper_invitations": {
                  Row: {
                    "expires_at": string,"guardianship_id": string | null,"id": string,"player_user_id": string,"relationship": Database["public"]['Enums']["guardianship_relationship"],"responded_at": string | null,"revoked_at": string | null,"sent_at": string,"status": Database["public"]['Enums']["invitation_status"],"target_email": string,"token_hash": string
                  }
                  ComputedFields: never
                  Insert: {
                    "expires_at": string,"guardianship_id"?: string | null,"id"?: string,"player_user_id": string,"relationship": Database["public"]['Enums']["guardianship_relationship"],"responded_at"?: string | null,"revoked_at"?: string | null,"sent_at"?: string,"status"?: Database["public"]['Enums']["invitation_status"],"target_email": string,"token_hash": string
                  }
                  Update: {
                    "expires_at"?: string,"guardianship_id"?: string | null,"id"?: string,"player_user_id"?: string,"relationship"?: Database["public"]['Enums']["guardianship_relationship"],"responded_at"?: string | null,"revoked_at"?: string | null,"sent_at"?: string,"status"?: Database["public"]['Enums']["invitation_status"],"target_email"?: string,"token_hash"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "helper_invitations_guardianship_id_fkey"
      columns: ["guardianship_id"]
isOneToOne: false
      referencedRelation: "guardianships"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "helper_invitations_player_user_id_fkey"
      columns: ["player_user_id"]
isOneToOne: false
      referencedRelation: "users"
      referencedColumns: ["id"]
    }
                  ]
                },"ledger": {
                  Row: {
                    "amount_cents": number,"chargeback_id": number | null,"checkout_attempt_id": string | null,"created_at": string,"currency": string,"id": number,"manual_reference": string | null,"organization_id": string,"payment_id": number | null,"payout_id": string | null,"refund_id": number | null,"tournament_id": string,"type": Database["public"]['Enums']["ledger_entry_type"]
                  }
                  ComputedFields: never
                  Insert: {
                    "amount_cents": number,"chargeback_id"?: number | null,"checkout_attempt_id"?: string | null,"created_at"?: string,"currency"?: string,"id"?: never,"manual_reference"?: string | null,"organization_id": string,"payment_id"?: number | null,"payout_id"?: string | null,"refund_id"?: number | null,"tournament_id": string,"type": Database["public"]['Enums']["ledger_entry_type"]
                  }
                  Update: {
                    "amount_cents"?: number,"chargeback_id"?: number | null,"checkout_attempt_id"?: string | null,"created_at"?: string,"currency"?: string,"id"?: never,"manual_reference"?: string | null,"organization_id"?: string,"payment_id"?: number | null,"payout_id"?: string | null,"refund_id"?: number | null,"tournament_id"?: string,"type"?: Database["public"]['Enums']["ledger_entry_type"]
                  }
                  Relationships: [
                    {
      foreignKeyName: "ledger_chargeback_id_fkey"
      columns: ["chargeback_id"]
isOneToOne: false
      referencedRelation: "chargebacks"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "ledger_checkout_attempt_id_fkey"
      columns: ["checkout_attempt_id"]
isOneToOne: false
      referencedRelation: "checkout_attempts"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "ledger_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "ledger_payment_id_fkey"
      columns: ["payment_id"]
isOneToOne: false
      referencedRelation: "payments"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "ledger_payout_id_fkey"
      columns: ["payout_id"]
isOneToOne: false
      referencedRelation: "payouts"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "ledger_refund_id_fkey"
      columns: ["refund_id"]
isOneToOne: false
      referencedRelation: "refunds"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "ledger_tournament_id_fkey"
      columns: ["tournament_id"]
isOneToOne: false
      referencedRelation: "tournaments"
      referencedColumns: ["id"]
    }
                  ]
                },"national_players": {
                  Row: {
                    "country": string,"created_at": string,"id": number,"name": string,"status": Database["public"]['Enums']["player_status"],"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "country": string,"created_at"?: string,"id": number,"name": string,"status"?: Database["public"]['Enums']["player_status"],"updated_at"?: string
                  }
                  Update: {
                    "country"?: string,"created_at"?: string,"id"?: number,"name"?: string,"status"?: Database["public"]['Enums']["player_status"],"updated_at"?: string
                  }
                  Relationships: [
                    
                  ]
                },"national_ratings": {
                  Row: {
                    "country": string,"id": number,"month": string,"rating": number | null,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "country": string,"id": number,"month": string,"rating"?: number | null,"updated_at"?: string
                  }
                  Update: {
                    "country"?: string,"id"?: number,"month"?: string,"rating"?: number | null,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "national_ratings_id_country_fkey"
      columns: ["id","country"]
isOneToOne: false
      referencedRelation: "national_players"
      referencedColumns: ["id","country"]
    }
                  ]
                },"oku_verifications": {
                  Row: {
                    "document_path": string,"player_id": string,"review_note": string | null,"reviewed_at": string | null,"reviewed_by": string | null,"status": Database["public"]['Enums']["approval_status"],"submitted_at": string,"submitted_by": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "document_path": string,"player_id": string,"review_note"?: string | null,"reviewed_at"?: string | null,"reviewed_by"?: string | null,"status"?: Database["public"]['Enums']["approval_status"],"submitted_at"?: string,"submitted_by"?: string | null
                  }
                  Update: {
                    "document_path"?: string,"player_id"?: string,"review_note"?: string | null,"reviewed_at"?: string | null,"reviewed_by"?: string | null,"status"?: Database["public"]['Enums']["approval_status"],"submitted_at"?: string,"submitted_by"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "oku_verifications_player_id_fkey"
      columns: ["player_id"]
isOneToOne: true
      referencedRelation: "players"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "oku_verifications_reviewed_by_fkey"
      columns: ["reviewed_by"]
isOneToOne: false
      referencedRelation: "users"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "oku_verifications_submitted_by_fkey"
      columns: ["submitted_by"]
isOneToOne: false
      referencedRelation: "users"
      referencedColumns: ["id"]
    }
                  ]
                },"organization_applications": {
                  Row: {
                    "entity_type": Database["public"]['Enums']["org_entity_type"],"id": number,"organization_id": string,"past_tournament_refs": string | null,"registered_name": string,"registration_number": string | null,"review_note": string | null,"reviewed_at": string | null,"reviewed_by": string | null,"status": Database["public"]['Enums']["approval_status"],"submitted_at": string,"submitted_by": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "entity_type": Database["public"]['Enums']["org_entity_type"],"id"?: never,"organization_id": string,"past_tournament_refs"?: string | null,"registered_name": string,"registration_number"?: string | null,"review_note"?: string | null,"reviewed_at"?: string | null,"reviewed_by"?: string | null,"status"?: Database["public"]['Enums']["approval_status"],"submitted_at"?: string,"submitted_by"?: string | null
                  }
                  Update: {
                    "entity_type"?: Database["public"]['Enums']["org_entity_type"],"id"?: never,"organization_id"?: string,"past_tournament_refs"?: string | null,"registered_name"?: string,"registration_number"?: string | null,"review_note"?: string | null,"reviewed_at"?: string | null,"reviewed_by"?: string | null,"status"?: Database["public"]['Enums']["approval_status"],"submitted_at"?: string,"submitted_by"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "organization_applications_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "organization_applications_reviewed_by_fkey"
      columns: ["reviewed_by"]
isOneToOne: false
      referencedRelation: "users"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "organization_applications_submitted_by_fkey"
      columns: ["submitted_by"]
isOneToOne: false
      referencedRelation: "users"
      referencedColumns: ["id"]
    }
                  ]
                },"organization_bank_accounts": {
                  Row: {
                    "account_holder": string,"account_number": string,"bank_code": string,"bank_name": string,"checked_at": string | null,"chip_bank_account_id": number | null,"chip_bank_holder_name": string | null,"created_at": string,"created_by": string | null,"id": string,"is_active": boolean,"organization_id": string,"redacted_at": string | null,"rejection_reason": string | null,"review_note": string | null,"reviewed_at": string | null,"reviewed_by": string | null,"status": Database["public"]['Enums']["bank_account_status"]
                  }
                  ComputedFields: never
                  Insert: {
                    "account_holder": string,"account_number": string,"bank_code": string,"bank_name": string,"checked_at"?: string | null,"chip_bank_account_id"?: number | null,"chip_bank_holder_name"?: string | null,"created_at"?: string,"created_by"?: string | null,"id"?: string,"is_active"?: boolean,"organization_id": string,"redacted_at"?: string | null,"rejection_reason"?: string | null,"review_note"?: string | null,"reviewed_at"?: string | null,"reviewed_by"?: string | null,"status"?: Database["public"]['Enums']["bank_account_status"]
                  }
                  Update: {
                    "account_holder"?: string,"account_number"?: string,"bank_code"?: string,"bank_name"?: string,"checked_at"?: string | null,"chip_bank_account_id"?: number | null,"chip_bank_holder_name"?: string | null,"created_at"?: string,"created_by"?: string | null,"id"?: string,"is_active"?: boolean,"organization_id"?: string,"redacted_at"?: string | null,"rejection_reason"?: string | null,"review_note"?: string | null,"reviewed_at"?: string | null,"reviewed_by"?: string | null,"status"?: Database["public"]['Enums']["bank_account_status"]
                  }
                  Relationships: [
                    {
      foreignKeyName: "organization_bank_accounts_created_by_fkey"
      columns: ["created_by"]
isOneToOne: false
      referencedRelation: "users"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "organization_bank_accounts_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "organization_bank_accounts_reviewed_by_fkey"
      columns: ["reviewed_by"]
isOneToOne: false
      referencedRelation: "users"
      referencedColumns: ["id"]
    }
                  ]
                },"organization_documents": {
                  Row: {
                    "created_at": string,"id": string,"organization_id": string,"original_filename": string | null,"storage_path": string,"uploaded_by": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"id"?: string,"organization_id": string,"original_filename"?: string | null,"storage_path": string,"uploaded_by"?: string | null
                  }
                  Update: {
                    "created_at"?: string,"id"?: string,"organization_id"?: string,"original_filename"?: string | null,"storage_path"?: string,"uploaded_by"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "organization_documents_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "organization_documents_uploaded_by_fkey"
      columns: ["uploaded_by"]
isOneToOne: false
      referencedRelation: "users"
      referencedColumns: ["id"]
    }
                  ]
                },"organization_invitations": {
                  Row: {
                    "email": string,"expires_at": string,"id": string,"invited_by": string | null,"organization_id": string,"responded_at": string | null,"revoked_at": string | null,"revoked_by": string | null,"role_id": number,"sent_at": string,"status": Database["public"]['Enums']["invitation_status"],"token_hash": string
                  }
                  ComputedFields: never
                  Insert: {
                    "email": string,"expires_at": string,"id"?: string,"invited_by"?: string | null,"organization_id": string,"responded_at"?: string | null,"revoked_at"?: string | null,"revoked_by"?: string | null,"role_id": number,"sent_at"?: string,"status"?: Database["public"]['Enums']["invitation_status"],"token_hash": string
                  }
                  Update: {
                    "email"?: string,"expires_at"?: string,"id"?: string,"invited_by"?: string | null,"organization_id"?: string,"responded_at"?: string | null,"revoked_at"?: string | null,"revoked_by"?: string | null,"role_id"?: number,"sent_at"?: string,"status"?: Database["public"]['Enums']["invitation_status"],"token_hash"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "organization_invitations_invited_by_fkey"
      columns: ["invited_by"]
isOneToOne: false
      referencedRelation: "users"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "organization_invitations_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "organization_invitations_revoked_by_fkey"
      columns: ["revoked_by"]
isOneToOne: false
      referencedRelation: "users"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "organization_invitations_role_id_fkey"
      columns: ["role_id"]
isOneToOne: false
      referencedRelation: "roles"
      referencedColumns: ["id"]
    }
                  ]
                },"organization_pricing_plans": {
                  Row: {
                    "created_at": string,"id": number,"organization_id": string,"plan": Database["public"]['Enums']["pricing_plan"]
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"id"?: never,"organization_id": string,"plan": Database["public"]['Enums']["pricing_plan"]
                  }
                  Update: {
                    "created_at"?: string,"id"?: never,"organization_id"?: string,"plan"?: Database["public"]['Enums']["pricing_plan"]
                  }
                  Relationships: [
                    {
      foreignKeyName: "organization_pricing_plans_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    }
                  ]
                },"organization_staff": {
                  Row: {
                    "joined_at": string,"organization_id": string,"role_id": number,"user_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "joined_at"?: string,"organization_id": string,"role_id": number,"user_id": string
                  }
                  Update: {
                    "joined_at"?: string,"organization_id"?: string,"role_id"?: number,"user_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "organization_staff_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "organization_staff_role_id_fkey"
      columns: ["role_id"]
isOneToOne: false
      referencedRelation: "roles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "organization_staff_user_id_fkey"
      columns: ["user_id"]
isOneToOne: false
      referencedRelation: "users"
      referencedColumns: ["id"]
    }
                  ]
                },"organizations": {
                  Row: {
                    "approved_at": string | null,"avatar_path": string | null,"created_at": string,"created_by": string | null,"deleted_at": string | null,"description": string | null,"email": string | null,"id": string,"links": Json | null,"name": string,"phone": string | null,"slug": string | null,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "approved_at"?: string | null,"avatar_path"?: string | null,"created_at"?: string,"created_by"?: string | null,"deleted_at"?: string | null,"description"?: string | null,"email"?: string | null,"id"?: string,"links"?: Json | null,"name": string,"phone"?: string | null,"slug"?: string | null,"updated_at"?: string
                  }
                  Update: {
                    "approved_at"?: string | null,"avatar_path"?: string | null,"created_at"?: string,"created_by"?: string | null,"deleted_at"?: string | null,"description"?: string | null,"email"?: string | null,"id"?: string,"links"?: Json | null,"name"?: string,"phone"?: string | null,"slug"?: string | null,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "organizations_created_by_fkey"
      columns: ["created_by"]
isOneToOne: false
      referencedRelation: "users"
      referencedColumns: ["id"]
    }
                  ]
                },"organizer_agreement_acceptances": {
                  Row: {
                    "accepted_at": string,"accepted_by": string | null,"id": number,"organization_id": string,"version": string
                  }
                  ComputedFields: never
                  Insert: {
                    "accepted_at"?: string,"accepted_by"?: string | null,"id"?: never,"organization_id": string,"version": string
                  }
                  Update: {
                    "accepted_at"?: string,"accepted_by"?: string | null,"id"?: never,"organization_id"?: string,"version"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "organizer_agreement_acceptances_accepted_by_fkey"
      columns: ["accepted_by"]
isOneToOne: false
      referencedRelation: "users"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "organizer_agreement_acceptances_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    }
                  ]
                },"payments": {
                  Row: {
                    "checkout_attempt_id": string,"entry_fee_id": number,"gross_amount_cents": number,"id": number,"net_amount_cents": number,"platform_fee_cents": number,"registration_id": string,"tournament_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "checkout_attempt_id": string,"entry_fee_id": number,"gross_amount_cents": number,"id"?: never,"net_amount_cents": number,"platform_fee_cents": number,"registration_id": string,"tournament_id": string
                  }
                  Update: {
                    "checkout_attempt_id"?: string,"entry_fee_id"?: number,"gross_amount_cents"?: number,"id"?: never,"net_amount_cents"?: number,"platform_fee_cents"?: number,"registration_id"?: string,"tournament_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "payments_checkout_attempt_id_fkey"
      columns: ["checkout_attempt_id"]
isOneToOne: false
      referencedRelation: "checkout_attempts"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "payments_registration_id_fkey"
      columns: ["registration_id"]
isOneToOne: false
      referencedRelation: "registrations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "payments_tournament_id_entry_fee_id_fkey"
      columns: ["tournament_id","entry_fee_id"]
isOneToOne: false
      referencedRelation: "tournament_entry_fees"
      referencedColumns: ["tournament_id","id"]
    },{
      foreignKeyName: "payments_tournament_id_fkey"
      columns: ["tournament_id"]
isOneToOne: false
      referencedRelation: "tournaments"
      referencedColumns: ["id"]
    }
                  ]
                },"payouts": {
                  Row: {
                    "amount_cents": number,"chip_receipt_url": string | null,"chip_send_instruction_id": number | null,"created_at": string,"early_payout_request_id": number | null,"failure_reason": string | null,"id": string,"processed_at": string | null,"recipient_org_bank_acc_id": string | null,"recipient_org_id": string,"requested_by": string | null,"send_budget_request_id": number | null,"sent_at": string | null,"status": Database["public"]['Enums']["payout_status"],"superseded_by": string | null,"tournament_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "amount_cents": number,"chip_receipt_url"?: string | null,"chip_send_instruction_id"?: number | null,"created_at"?: string,"early_payout_request_id"?: number | null,"failure_reason"?: string | null,"id"?: string,"processed_at"?: string | null,"recipient_org_bank_acc_id"?: string | null,"recipient_org_id": string,"requested_by"?: string | null,"send_budget_request_id"?: number | null,"sent_at"?: string | null,"status"?: Database["public"]['Enums']["payout_status"],"superseded_by"?: string | null,"tournament_id": string
                  }
                  Update: {
                    "amount_cents"?: number,"chip_receipt_url"?: string | null,"chip_send_instruction_id"?: number | null,"created_at"?: string,"early_payout_request_id"?: number | null,"failure_reason"?: string | null,"id"?: string,"processed_at"?: string | null,"recipient_org_bank_acc_id"?: string | null,"recipient_org_id"?: string,"requested_by"?: string | null,"send_budget_request_id"?: number | null,"sent_at"?: string | null,"status"?: Database["public"]['Enums']["payout_status"],"superseded_by"?: string | null,"tournament_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "payouts_early_payout_request_id_tournament_id_fkey"
      columns: ["early_payout_request_id","tournament_id"]
isOneToOne: false
      referencedRelation: "early_payout_requests"
      referencedColumns: ["id","tournament_id"]
    },{
      foreignKeyName: "payouts_recipient_org_bank_acc_id_recipient_org_id_fkey"
      columns: ["recipient_org_bank_acc_id","recipient_org_id"]
isOneToOne: false
      referencedRelation: "organization_bank_accounts"
      referencedColumns: ["id","organization_id"]
    },{
      foreignKeyName: "payouts_recipient_org_id_fkey"
      columns: ["recipient_org_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "payouts_requested_by_fkey"
      columns: ["requested_by"]
isOneToOne: false
      referencedRelation: "users"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "payouts_send_budget_request_id_fkey"
      columns: ["send_budget_request_id"]
isOneToOne: false
      referencedRelation: "send_budget_requests"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "payouts_superseded_by_fkey"
      columns: ["superseded_by"]
isOneToOne: false
      referencedRelation: "payouts"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "payouts_tournament_id_fkey"
      columns: ["tournament_id"]
isOneToOne: false
      referencedRelation: "tournaments"
      referencedColumns: ["id"]
    }
                  ]
                },"permissions": {
                  Row: {
                    "id": number,"key": string
                  }
                  ComputedFields: never
                  Insert: {
                    "id"?: never,"key": string
                  }
                  Update: {
                    "id"?: never,"key"?: string
                  }
                  Relationships: [
                    
                  ]
                },"player_details": {
                  Row: {
                    "contact_email": string | null,"date_of_birth": string,"id_hash": string | null,"id_last4": string | null,"id_type": Database["public"]['Enums']["id_type"] | null,"player_id": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "contact_email"?: string | null,"date_of_birth": string,"id_hash"?: string | null,"id_last4"?: string | null,"id_type"?: Database["public"]['Enums']["id_type"] | null,"player_id": string,"updated_at"?: string
                  }
                  Update: {
                    "contact_email"?: string | null,"date_of_birth"?: string,"id_hash"?: string | null,"id_last4"?: string | null,"id_type"?: Database["public"]['Enums']["id_type"] | null,"player_id"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "player_details_player_id_fkey"
      columns: ["player_id"]
isOneToOne: true
      referencedRelation: "players"
      referencedColumns: ["id"]
    }
                  ]
                },"players": {
                  Row: {
                    "avatar_path": string | null,"created_at": string,"fide_id": number | null,"first_name": string,"gender": Database["public"]['Enums']["gender"] | null,"id": string,"last_name": string,"national_rating_country": string | null,"national_rating_id": number | null,"nationality": string | null,"updated_at": string,"user_id": string | null,"current_fide_rating": {
              "blitz": number | null,
"id": number,
"month": string,
"rapid": number | null,
"standard": number | null,
"updated_at": string
            } | null,"current_mcf_rating": {
              "country": string,
"id": number,
"month": string,
"rating": number | null,
"updated_at": string
            } | null,"oku_verified": boolean | null
                  }
                  ComputedFields: "current_fide_rating" | "current_mcf_rating" | "oku_verified"
                  Insert: {
                    "avatar_path"?: string | null,"created_at"?: string,"fide_id"?: number | null,"first_name": string,"gender"?: Database["public"]['Enums']["gender"] | null,"id"?: string,"last_name": string,"national_rating_country"?: string | null,"national_rating_id"?: number | null,"nationality"?: string | null,"updated_at"?: string,"user_id"?: string | null
                  }
                  Update: {
                    "avatar_path"?: string | null,"created_at"?: string,"fide_id"?: number | null,"first_name"?: string,"gender"?: Database["public"]['Enums']["gender"] | null,"id"?: string,"last_name"?: string,"national_rating_country"?: string | null,"national_rating_id"?: number | null,"nationality"?: string | null,"updated_at"?: string,"user_id"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "players_fide_id_fkey"
      columns: ["fide_id"]
isOneToOne: true
      referencedRelation: "fide_players"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "players_national_rating_id_national_rating_country_fkey"
      columns: ["national_rating_id","national_rating_country"]
isOneToOne: true
      referencedRelation: "national_players"
      referencedColumns: ["id","country"]
    },{
      foreignKeyName: "players_user_id_fkey"
      columns: ["user_id"]
isOneToOne: true
      referencedRelation: "users"
      referencedColumns: ["id"]
    }
                  ]
                },"prize_awards": {
                  Row: {
                    "amount_cents": number,"approval": Database["public"]['Enums']["approval_status"],"bank_account_id": string | null,"category": string,"chip_receipt_url": string | null,"chip_send_instruction_id": number | null,"chip_send_limit_id": number | null,"created_at": string,"entered_by": string | null,"failure_reason": string | null,"forfeited_at": string | null,"id": string,"organization_id": string,"payee_player_id": string | null,"payee_reason": Database["public"]['Enums']["prize_payee_reason"] | null,"payment_id": string | null,"place": string | null,"player_id": string | null,"processed_at": string | null,"rejection_reason": string | null,"reviewed_at": string | null,"reviewed_by": string | null,"settled_amount_cents": number | null,"status": Database["public"]['Enums']["payout_status"],"tournament_id": string,"updated_at": string,"withdrawn_at": string | null,"withdrawn_by": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "amount_cents": number,"approval"?: Database["public"]['Enums']["approval_status"],"bank_account_id"?: string | null,"category": string,"chip_receipt_url"?: string | null,"chip_send_instruction_id"?: number | null,"chip_send_limit_id"?: number | null,"created_at"?: string,"entered_by"?: string | null,"failure_reason"?: string | null,"forfeited_at"?: string | null,"id"?: string,"organization_id": string,"payee_player_id"?: string | null,"payee_reason"?: Database["public"]['Enums']["prize_payee_reason"] | null,"payment_id"?: string | null,"place"?: string | null,"player_id"?: string | null,"processed_at"?: string | null,"rejection_reason"?: string | null,"reviewed_at"?: string | null,"reviewed_by"?: string | null,"settled_amount_cents"?: number | null,"status"?: Database["public"]['Enums']["payout_status"],"tournament_id": string,"updated_at"?: string,"withdrawn_at"?: string | null,"withdrawn_by"?: string | null
                  }
                  Update: {
                    "amount_cents"?: number,"approval"?: Database["public"]['Enums']["approval_status"],"bank_account_id"?: string | null,"category"?: string,"chip_receipt_url"?: string | null,"chip_send_instruction_id"?: number | null,"chip_send_limit_id"?: number | null,"created_at"?: string,"entered_by"?: string | null,"failure_reason"?: string | null,"forfeited_at"?: string | null,"id"?: string,"organization_id"?: string,"payee_player_id"?: string | null,"payee_reason"?: Database["public"]['Enums']["prize_payee_reason"] | null,"payment_id"?: string | null,"place"?: string | null,"player_id"?: string | null,"processed_at"?: string | null,"rejection_reason"?: string | null,"reviewed_at"?: string | null,"reviewed_by"?: string | null,"settled_amount_cents"?: number | null,"status"?: Database["public"]['Enums']["payout_status"],"tournament_id"?: string,"updated_at"?: string,"withdrawn_at"?: string | null,"withdrawn_by"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "prize_awards_bank_account_id_fkey"
      columns: ["bank_account_id"]
isOneToOne: false
      referencedRelation: "player_bank_accounts"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "prize_awards_entered_by_fkey"
      columns: ["entered_by"]
isOneToOne: false
      referencedRelation: "users"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "prize_awards_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "prize_awards_payee_player_id_fkey"
      columns: ["payee_player_id"]
isOneToOne: false
      referencedRelation: "players"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "prize_awards_payment_id_fkey"
      columns: ["payment_id"]
isOneToOne: false
      referencedRelation: "payments"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "prize_awards_player_id_fkey"
      columns: ["player_id"]
isOneToOne: false
      referencedRelation: "players"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "prize_awards_reviewed_by_fkey"
      columns: ["reviewed_by"]
isOneToOne: false
      referencedRelation: "users"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "prize_awards_tournament_id_fkey"
      columns: ["tournament_id"]
isOneToOne: false
      referencedRelation: "tournaments"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "prize_awards_withdrawn_by_fkey"
      columns: ["withdrawn_by"]
isOneToOne: false
      referencedRelation: "users"
      referencedColumns: ["id"]
    }
                  ]
                },"prize_funder_contacts": {
                  Row: {
                    "created_at": string,"funder_email": string,"funder_key": string,"funder_name": string,"tournament_id": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"funder_email": string,"funder_key"?: never,"funder_name": string,"tournament_id": string,"updated_at"?: string
                  }
                  Update: {
                    "created_at"?: string,"funder_email"?: string,"funder_key"?: never,"funder_name"?: string,"tournament_id"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "prize_funder_contacts_tournament_id_fkey"
      columns: ["tournament_id"]
isOneToOne: false
      referencedRelation: "tournaments"
      referencedColumns: ["id"]
    }
                  ]
                },"prize_fundings": {
                  Row: {
                    "amount_cents": number,"cancelled_at": string | null,"checkout_url": string | null,"chip_purchase_id": string | null,"created_at": string,"created_by": string | null,"funder_email": string,"funder_name": string,"id": string,"paid_at": string | null,"payment_id": string | null,"payment_method": string | null,"status": Database["public"]['Enums']["payment_status"],"tournament_id": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "amount_cents": number,"cancelled_at"?: string | null,"checkout_url"?: string | null,"chip_purchase_id"?: string | null,"created_at"?: string,"created_by"?: string | null,"funder_email": string,"funder_name": string,"id"?: string,"paid_at"?: string | null,"payment_id"?: string | null,"payment_method"?: string | null,"status"?: Database["public"]['Enums']["payment_status"],"tournament_id": string,"updated_at"?: string
                  }
                  Update: {
                    "amount_cents"?: number,"cancelled_at"?: string | null,"checkout_url"?: string | null,"chip_purchase_id"?: string | null,"created_at"?: string,"created_by"?: string | null,"funder_email"?: string,"funder_name"?: string,"id"?: string,"paid_at"?: string | null,"payment_id"?: string | null,"payment_method"?: string | null,"status"?: Database["public"]['Enums']["payment_status"],"tournament_id"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "prize_fundings_created_by_fkey"
      columns: ["created_by"]
isOneToOne: false
      referencedRelation: "users"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "prize_fundings_payment_id_fkey"
      columns: ["payment_id"]
isOneToOne: false
      referencedRelation: "payments"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "prize_fundings_tournament_id_fkey"
      columns: ["tournament_id"]
isOneToOne: false
      referencedRelation: "tournaments"
      referencedColumns: ["id"]
    }
                  ]
                },"prize_returns": {
                  Row: {
                    "amount_cents": number,"chip_refund_id": string | null,"failed_at": string | null,"id": string,"last_fired_at": string | null,"manual_reference": string | null,"payment_id": string | null,"prize_funding_id": string,"processed_at": string | null,"queued_at": string,"reason": Database["public"]['Enums']["prize_return_reason"],"recorded_by": string | null,"tournament_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "amount_cents": number,"chip_refund_id"?: string | null,"failed_at"?: string | null,"id"?: string,"last_fired_at"?: string | null,"manual_reference"?: string | null,"payment_id"?: string | null,"prize_funding_id": string,"processed_at"?: string | null,"queued_at"?: string,"reason": Database["public"]['Enums']["prize_return_reason"],"recorded_by"?: string | null,"tournament_id": string
                  }
                  Update: {
                    "amount_cents"?: number,"chip_refund_id"?: string | null,"failed_at"?: string | null,"id"?: string,"last_fired_at"?: string | null,"manual_reference"?: string | null,"payment_id"?: string | null,"prize_funding_id"?: string,"processed_at"?: string | null,"queued_at"?: string,"reason"?: Database["public"]['Enums']["prize_return_reason"],"recorded_by"?: string | null,"tournament_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "prize_returns_payment_id_fkey"
      columns: ["payment_id"]
isOneToOne: false
      referencedRelation: "payments"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "prize_returns_prize_funding_id_fkey"
      columns: ["prize_funding_id"]
isOneToOne: false
      referencedRelation: "prize_fundings"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "prize_returns_recorded_by_fkey"
      columns: ["recorded_by"]
isOneToOne: false
      referencedRelation: "users"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "prize_returns_tournament_id_fkey"
      columns: ["tournament_id"]
isOneToOne: false
      referencedRelation: "tournaments"
      referencedColumns: ["id"]
    }
                  ]
                },"profile_claim_requests": {
                  Row: {
                    "created_at": string,"id": string,"player_id": string,"review_note": string | null,"reviewed_at": string | null,"reviewed_by": string | null,"status": Database["public"]['Enums']["approval_status"],"user_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"id"?: string,"player_id": string,"review_note"?: string | null,"reviewed_at"?: string | null,"reviewed_by"?: string | null,"status"?: Database["public"]['Enums']["approval_status"],"user_id": string
                  }
                  Update: {
                    "created_at"?: string,"id"?: string,"player_id"?: string,"review_note"?: string | null,"reviewed_at"?: string | null,"reviewed_by"?: string | null,"status"?: Database["public"]['Enums']["approval_status"],"user_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "profile_claim_requests_player_id_fkey"
      columns: ["player_id"]
isOneToOne: false
      referencedRelation: "players"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "profile_claim_requests_reviewed_by_fkey"
      columns: ["reviewed_by"]
isOneToOne: false
      referencedRelation: "users"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "profile_claim_requests_user_id_fkey"
      columns: ["user_id"]
isOneToOne: false
      referencedRelation: "users"
      referencedColumns: ["id"]
    }
                  ]
                },"refunds": {
                  Row: {
                    "chip_refund_id": string | null,"created_at": string,"failed_at": string | null,"id": number,"last_fired_at": string | null,"payment_id": number,"processed_at": string | null,"reason": Database["public"]['Enums']["refund_reason"],"registration_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "chip_refund_id"?: string | null,"created_at"?: string,"failed_at"?: string | null,"id"?: never,"last_fired_at"?: string | null,"payment_id": number,"processed_at"?: string | null,"reason": Database["public"]['Enums']["refund_reason"],"registration_id": string
                  }
                  Update: {
                    "chip_refund_id"?: string | null,"created_at"?: string,"failed_at"?: string | null,"id"?: never,"last_fired_at"?: string | null,"payment_id"?: number,"processed_at"?: string | null,"reason"?: Database["public"]['Enums']["refund_reason"],"registration_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "refunds_payment_id_registration_id_fkey"
      columns: ["payment_id","registration_id"]
isOneToOne: false
      referencedRelation: "payments"
      referencedColumns: ["id","registration_id"]
    },{
      foreignKeyName: "refunds_registration_id_fkey"
      columns: ["registration_id"]
isOneToOne: false
      referencedRelation: "registrations"
      referencedColumns: ["id"]
    }
                  ]
                },"registrations": {
                  Row: {
                    "cancellation_reason": Database["public"]['Enums']["registration_cancellation_reason"] | null,"cancelled_at": string | null,"confirmed_at": string | null,"created_at": string,"current_payment_id": number | null,"entry_fee_id": number,"id": string,"player_id": string | null,"status": Database["public"]['Enums']["registration_status"],"tournament_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "cancellation_reason"?: Database["public"]['Enums']["registration_cancellation_reason"] | null,"cancelled_at"?: string | null,"confirmed_at"?: string | null,"created_at"?: string,"current_payment_id"?: number | null,"entry_fee_id": number,"id"?: string,"player_id"?: string | null,"status"?: Database["public"]['Enums']["registration_status"],"tournament_id": string
                  }
                  Update: {
                    "cancellation_reason"?: Database["public"]['Enums']["registration_cancellation_reason"] | null,"cancelled_at"?: string | null,"confirmed_at"?: string | null,"created_at"?: string,"current_payment_id"?: number | null,"entry_fee_id"?: number,"id"?: string,"player_id"?: string | null,"status"?: Database["public"]['Enums']["registration_status"],"tournament_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "registrations_current_payment_id_fkey"
      columns: ["current_payment_id"]
isOneToOne: false
      referencedRelation: "payments"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "registrations_player_id_fkey"
      columns: ["player_id"]
isOneToOne: false
      referencedRelation: "players"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "registrations_tournament_id_entry_fee_id_fkey"
      columns: ["tournament_id","entry_fee_id"]
isOneToOne: false
      referencedRelation: "tournament_entry_fees"
      referencedColumns: ["tournament_id","id"]
    },{
      foreignKeyName: "registrations_tournament_id_fkey"
      columns: ["tournament_id"]
isOneToOne: false
      referencedRelation: "tournaments"
      referencedColumns: ["id"]
    }
                  ]
                },"role_permissions": {
                  Row: {
                    "permission_id": number,"role_id": number
                  }
                  ComputedFields: never
                  Insert: {
                    "permission_id": number,"role_id": number
                  }
                  Update: {
                    "permission_id"?: number,"role_id"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "role_permissions_permission_id_fkey"
      columns: ["permission_id"]
isOneToOne: false
      referencedRelation: "permissions"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "role_permissions_role_id_fkey"
      columns: ["role_id"]
isOneToOne: false
      referencedRelation: "roles"
      referencedColumns: ["id"]
    }
                  ]
                },"roles": {
                  Row: {
                    "id": number,"name": string,"scope": Database["public"]['Enums']["role_scope"]
                  }
                  ComputedFields: never
                  Insert: {
                    "id"?: never,"name": string,"scope": Database["public"]['Enums']["role_scope"]
                  }
                  Update: {
                    "id"?: never,"name"?: string,"scope"?: Database["public"]['Enums']["role_scope"]
                  }
                  Relationships: [
                    
                  ]
                },"send_budget_requests": {
                  Row: {
                    "amount_cents": number,"approved_at": string | null,"chip_send_limit_id": number,"created_at": string,"expired_at": string | null,"expiry_reason": string | null,"id": number
                  }
                  ComputedFields: never
                  Insert: {
                    "amount_cents": number,"approved_at"?: string | null,"chip_send_limit_id": number,"created_at"?: string,"expired_at"?: string | null,"expiry_reason"?: string | null,"id"?: never
                  }
                  Update: {
                    "amount_cents"?: number,"approved_at"?: string | null,"chip_send_limit_id"?: number,"created_at"?: string,"expired_at"?: string | null,"expiry_reason"?: string | null,"id"?: never
                  }
                  Relationships: [
                    
                  ]
                },"sensitive_data_consents": {
                  Row: {
                    "category": Database["public"]['Enums']["sensitive_data_category"],"created_at": string,"granted_by": string | null,"id": number,"on_behalf_basis": Database["public"]['Enums']["guardianship_basis"] | null,"player_id": string,"version": string,"withdrawn_at": string | null,"withdrawn_by": string | null,"withdrawn_on_behalf_basis": Database["public"]['Enums']["guardianship_basis"] | null
                  }
                  ComputedFields: never
                  Insert: {
                    "category": Database["public"]['Enums']["sensitive_data_category"],"created_at"?: string,"granted_by"?: string | null,"id"?: never,"on_behalf_basis"?: Database["public"]['Enums']["guardianship_basis"] | null,"player_id": string,"version": string,"withdrawn_at"?: string | null,"withdrawn_by"?: string | null,"withdrawn_on_behalf_basis"?: Database["public"]['Enums']["guardianship_basis"] | null
                  }
                  Update: {
                    "category"?: Database["public"]['Enums']["sensitive_data_category"],"created_at"?: string,"granted_by"?: string | null,"id"?: never,"on_behalf_basis"?: Database["public"]['Enums']["guardianship_basis"] | null,"player_id"?: string,"version"?: string,"withdrawn_at"?: string | null,"withdrawn_by"?: string | null,"withdrawn_on_behalf_basis"?: Database["public"]['Enums']["guardianship_basis"] | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "sensitive_data_consents_granted_by_fkey"
      columns: ["granted_by"]
isOneToOne: false
      referencedRelation: "users"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "sensitive_data_consents_player_id_fkey"
      columns: ["player_id"]
isOneToOne: false
      referencedRelation: "players"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "sensitive_data_consents_withdrawn_by_fkey"
      columns: ["withdrawn_by"]
isOneToOne: false
      referencedRelation: "users"
      referencedColumns: ["id"]
    }
                  ]
                },"terms_acceptances": {
                  Row: {
                    "accepted_at": string,"accepted_by": string | null,"id": number,"on_behalf": string,"on_behalf_basis": Database["public"]['Enums']["guardianship_basis"] | null,"version": string
                  }
                  ComputedFields: never
                  Insert: {
                    "accepted_at"?: string,"accepted_by"?: string | null,"id"?: never,"on_behalf": string,"on_behalf_basis"?: Database["public"]['Enums']["guardianship_basis"] | null,"version": string
                  }
                  Update: {
                    "accepted_at"?: string,"accepted_by"?: string | null,"id"?: never,"on_behalf"?: string,"on_behalf_basis"?: Database["public"]['Enums']["guardianship_basis"] | null,"version"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "terms_acceptances_accepted_by_fkey"
      columns: ["accepted_by"]
isOneToOne: false
      referencedRelation: "users"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "terms_acceptances_on_behalf_fkey"
      columns: ["on_behalf"]
isOneToOne: false
      referencedRelation: "players"
      referencedColumns: ["id"]
    }
                  ]
                },"tournament_cancellation_requests": {
                  Row: {
                    "id": number,"reason": string,"requested_at": string,"requested_by": string | null,"review_note": string | null,"reviewed_at": string | null,"reviewed_by": string | null,"status": Database["public"]['Enums']["approval_status"],"tournament_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "id"?: never,"reason": string,"requested_at"?: string,"requested_by"?: string | null,"review_note"?: string | null,"reviewed_at"?: string | null,"reviewed_by"?: string | null,"status"?: Database["public"]['Enums']["approval_status"],"tournament_id": string
                  }
                  Update: {
                    "id"?: never,"reason"?: string,"requested_at"?: string,"requested_by"?: string | null,"review_note"?: string | null,"reviewed_at"?: string | null,"reviewed_by"?: string | null,"status"?: Database["public"]['Enums']["approval_status"],"tournament_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "tournament_cancellation_requests_requested_by_fkey"
      columns: ["requested_by"]
isOneToOne: false
      referencedRelation: "users"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "tournament_cancellation_requests_reviewed_by_fkey"
      columns: ["reviewed_by"]
isOneToOne: false
      referencedRelation: "users"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "tournament_cancellation_requests_tournament_id_fkey"
      columns: ["tournament_id"]
isOneToOne: false
      referencedRelation: "tournaments"
      referencedColumns: ["id"]
    }
                  ]
                },"tournament_details": {
                  Row: {
                    "beneficiary_accepted_at": string | null,"beneficiary_organization_id": string | null,"commission_min_cents": number | null,"commission_rate": number | null,"published_by": string | null,"tournament_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "beneficiary_accepted_at"?: string | null,"beneficiary_organization_id"?: string | null,"commission_min_cents"?: number | null,"commission_rate"?: number | null,"published_by"?: string | null,"tournament_id": string
                  }
                  Update: {
                    "beneficiary_accepted_at"?: string | null,"beneficiary_organization_id"?: string | null,"commission_min_cents"?: number | null,"commission_rate"?: number | null,"published_by"?: string | null,"tournament_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "tournament_details_beneficiary_organization_id_fkey"
      columns: ["beneficiary_organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "tournament_details_published_by_fkey"
      columns: ["published_by"]
isOneToOne: false
      referencedRelation: "users"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "tournament_details_tournament_id_fkey"
      columns: ["tournament_id"]
isOneToOne: true
      referencedRelation: "tournaments"
      referencedColumns: ["id"]
    }
                  ]
                },"tournament_entry_fees": {
                  Row: {
                    "amount_cents": number,"created_at": string,"early_bird_discount_cents": number | null,"early_bird_until": string | null,"id": number,"late_fee_cents": number | null,"late_from": string | null,"max_age": number | null,"max_rating": number | null,"min_age": number | null,"min_rating": number | null,"nationality": string | null,"tier": Database["public"]['Enums']["entry_fee_tier"],"titles": Database["public"]['Enums']["chess_title"][] | null,"tournament_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "amount_cents": number,"created_at"?: string,"early_bird_discount_cents"?: number | null,"early_bird_until"?: string | null,"id": number,"late_fee_cents"?: number | null,"late_from"?: string | null,"max_age"?: number | null,"max_rating"?: number | null,"min_age"?: number | null,"min_rating"?: number | null,"nationality"?: string | null,"tier": Database["public"]['Enums']["entry_fee_tier"],"titles"?: Database["public"]['Enums']["chess_title"][] | null,"tournament_id": string
                  }
                  Update: {
                    "amount_cents"?: number,"created_at"?: string,"early_bird_discount_cents"?: number | null,"early_bird_until"?: string | null,"id"?: number,"late_fee_cents"?: number | null,"late_from"?: string | null,"max_age"?: number | null,"max_rating"?: number | null,"min_age"?: number | null,"min_rating"?: number | null,"nationality"?: string | null,"tier"?: Database["public"]['Enums']["entry_fee_tier"],"titles"?: Database["public"]['Enums']["chess_title"][] | null,"tournament_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "tournament_entry_fees_tournament_id_fkey"
      columns: ["tournament_id"]
isOneToOne: false
      referencedRelation: "tournaments"
      referencedColumns: ["id"]
    }
                  ]
                },"tournament_prize_categories": {
                  Row: {
                    "created_at": string,"id": string,"name": string,"sort_order": number,"tournament_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"id"?: string,"name": string,"sort_order": number,"tournament_id": string
                  }
                  Update: {
                    "created_at"?: string,"id"?: string,"name"?: string,"sort_order"?: number,"tournament_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "tournament_prize_categories_tournament_id_fkey"
      columns: ["tournament_id"]
isOneToOne: false
      referencedRelation: "tournaments"
      referencedColumns: ["id"]
    }
                  ]
                },"tournament_prizes": {
                  Row: {
                    "cash_cents": number | null,"category_id": string,"created_at": string,"description": string | null,"id": string,"items": Database["public"]['Enums']["prize_item"][],"placement": number | null,"tournament_id": string,"winner": string | null,"winner_entered_at": string | null,"winner_entered_by": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "cash_cents"?: number | null,"category_id": string,"created_at"?: string,"description"?: string | null,"id"?: string,"items"?: Database["public"]['Enums']["prize_item"][],"placement"?: number | null,"tournament_id": string,"winner"?: string | null,"winner_entered_at"?: string | null,"winner_entered_by"?: string | null
                  }
                  Update: {
                    "cash_cents"?: number | null,"category_id"?: string,"created_at"?: string,"description"?: string | null,"id"?: string,"items"?: Database["public"]['Enums']["prize_item"][],"placement"?: number | null,"tournament_id"?: string,"winner"?: string | null,"winner_entered_at"?: string | null,"winner_entered_by"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "tournament_prizes_tournament_id_category_id_fkey"
      columns: ["tournament_id","category_id"]
isOneToOne: false
      referencedRelation: "tournament_prize_categories"
      referencedColumns: ["tournament_id","id"]
    },{
      foreignKeyName: "tournament_prizes_tournament_id_fkey"
      columns: ["tournament_id"]
isOneToOne: false
      referencedRelation: "tournaments"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "tournament_prizes_winner_entered_by_fkey"
      columns: ["winner_entered_by"]
isOneToOne: false
      referencedRelation: "users"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "tournament_prizes_winner_fkey"
      columns: ["winner"]
isOneToOne: false
      referencedRelation: "players"
      referencedColumns: ["id"]
    }
                  ]
                },"tournament_reschedule_requests": {
                  Row: {
                    "choice_deadline": string | null,"id": number,"new_end_date": string,"new_start_date": string,"old_end_date": string,"old_start_date": string,"reason": string,"requested_at": string,"requested_by": string | null,"review_note": string | null,"reviewed_at": string | null,"reviewed_by": string | null,"status": Database["public"]['Enums']["approval_status"],"tournament_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "choice_deadline"?: string | null,"id"?: never,"new_end_date": string,"new_start_date": string,"old_end_date": string,"old_start_date": string,"reason": string,"requested_at"?: string,"requested_by"?: string | null,"review_note"?: string | null,"reviewed_at"?: string | null,"reviewed_by"?: string | null,"status"?: Database["public"]['Enums']["approval_status"],"tournament_id": string
                  }
                  Update: {
                    "choice_deadline"?: string | null,"id"?: never,"new_end_date"?: string,"new_start_date"?: string,"old_end_date"?: string,"old_start_date"?: string,"reason"?: string,"requested_at"?: string,"requested_by"?: string | null,"review_note"?: string | null,"reviewed_at"?: string | null,"reviewed_by"?: string | null,"status"?: Database["public"]['Enums']["approval_status"],"tournament_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "tournament_reschedule_requests_requested_by_fkey"
      columns: ["requested_by"]
isOneToOne: false
      referencedRelation: "users"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "tournament_reschedule_requests_reviewed_by_fkey"
      columns: ["reviewed_by"]
isOneToOne: false
      referencedRelation: "users"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "tournament_reschedule_requests_tournament_id_fkey"
      columns: ["tournament_id"]
isOneToOne: false
      referencedRelation: "tournaments"
      referencedColumns: ["id"]
    }
                  ]
                },"tournament_reschedule_responses": {
                  Row: {
                    "choice": Database["public"]['Enums']["reschedule_choice"] | null,"refund_id": number | null,"registration_id": string,"request_id": number,"responded_at": string | null,"responded_by": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "choice"?: Database["public"]['Enums']["reschedule_choice"] | null,"refund_id"?: number | null,"registration_id": string,"request_id": number,"responded_at"?: string | null,"responded_by"?: string | null
                  }
                  Update: {
                    "choice"?: Database["public"]['Enums']["reschedule_choice"] | null,"refund_id"?: number | null,"registration_id"?: string,"request_id"?: number,"responded_at"?: string | null,"responded_by"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "tournament_reschedule_responses_refund_id_fkey"
      columns: ["refund_id"]
isOneToOne: false
      referencedRelation: "refunds"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "tournament_reschedule_responses_registration_id_fkey"
      columns: ["registration_id"]
isOneToOne: false
      referencedRelation: "registrations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "tournament_reschedule_responses_request_id_fkey"
      columns: ["request_id"]
isOneToOne: false
      referencedRelation: "tournament_reschedule_requests"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "tournament_reschedule_responses_responded_by_fkey"
      columns: ["responded_by"]
isOneToOne: false
      referencedRelation: "users"
      referencedColumns: ["id"]
    }
                  ]
                },"tournament_schedules": {
                  Row: {
                    "created_at": string,"ends_at": string,"sort_order": number,"starts_at": string,"title": string,"tournament_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"ends_at": string,"sort_order": number,"starts_at": string,"title": string,"tournament_id": string
                  }
                  Update: {
                    "created_at"?: string,"ends_at"?: string,"sort_order"?: number,"starts_at"?: string,"title"?: string,"tournament_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "tournament_schedules_tournament_id_fkey"
      columns: ["tournament_id"]
isOneToOne: false
      referencedRelation: "tournaments"
      referencedColumns: ["id"]
    }
                  ]
                },"tournaments": {
                  Row: {
                    "age_cutoff": Database["public"]['Enums']["age_cutoff"] | null,"base_minutes": number,"created_at": string,"delay_seconds": number,"description": string | null,"end_date": string | null,"format": Database["public"]['Enums']["tournament_format"] | null,"gender": Database["public"]['Enums']["gender"] | null,"id": string,"increment_seconds": number,"is_fide_rated": boolean,"is_national_rated": boolean,"max_age": number | null,"max_participants": number | null,"max_rating": number | null,"min_age": number | null,"name": string,"nationality": string | null,"organization_id": string,"published_at": string | null,"registration_closed_at": string | null,"registration_deadline": string | null,"rounds": number | null,"slug": string | null,"start_date": string | null,"status": Database["public"]['Enums']["tournament_status"],"time_control_category": Database["public"]['Enums']["time_control_category"] | null,"timezone": string,"updated_at": string,"venue_city": string | null,"venue_country": string,"venue_name": string | null,"venue_state": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "age_cutoff"?: Database["public"]['Enums']["age_cutoff"] | null,"base_minutes"?: number,"created_at"?: string,"delay_seconds"?: number,"description"?: string | null,"end_date"?: string | null,"format"?: Database["public"]['Enums']["tournament_format"] | null,"gender"?: Database["public"]['Enums']["gender"] | null,"id"?: string,"increment_seconds"?: number,"is_fide_rated"?: boolean,"is_national_rated"?: boolean,"max_age"?: number | null,"max_participants"?: number | null,"max_rating"?: number | null,"min_age"?: number | null,"name": string,"nationality"?: string | null,"organization_id": string,"published_at"?: string | null,"registration_closed_at"?: string | null,"registration_deadline"?: string | null,"rounds"?: number | null,"slug"?: string | null,"start_date"?: string | null,"status"?: Database["public"]['Enums']["tournament_status"],"time_control_category"?: Database["public"]['Enums']["time_control_category"] | null,"timezone"?: string,"updated_at"?: string,"venue_city"?: string | null,"venue_country"?: string,"venue_name"?: string | null,"venue_state"?: string | null
                  }
                  Update: {
                    "age_cutoff"?: Database["public"]['Enums']["age_cutoff"] | null,"base_minutes"?: number,"created_at"?: string,"delay_seconds"?: number,"description"?: string | null,"end_date"?: string | null,"format"?: Database["public"]['Enums']["tournament_format"] | null,"gender"?: Database["public"]['Enums']["gender"] | null,"id"?: string,"increment_seconds"?: number,"is_fide_rated"?: boolean,"is_national_rated"?: boolean,"max_age"?: number | null,"max_participants"?: number | null,"max_rating"?: number | null,"min_age"?: number | null,"name"?: string,"nationality"?: string | null,"organization_id"?: string,"published_at"?: string | null,"registration_closed_at"?: string | null,"registration_deadline"?: string | null,"rounds"?: number | null,"slug"?: string | null,"start_date"?: string | null,"status"?: Database["public"]['Enums']["tournament_status"],"time_control_category"?: Database["public"]['Enums']["time_control_category"] | null,"timezone"?: string,"updated_at"?: string,"venue_city"?: string | null,"venue_country"?: string,"venue_name"?: string | null,"venue_state"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "tournaments_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    }
                  ]
                },"user_global_roles": {
                  Row: {
                    "role_id": number,"user_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "role_id": number,"user_id": string
                  }
                  Update: {
                    "role_id"?: number,"user_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "user_global_roles_role_id_fkey"
      columns: ["role_id"]
isOneToOne: false
      referencedRelation: "roles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "user_global_roles_user_id_fkey"
      columns: ["user_id"]
isOneToOne: false
      referencedRelation: "users"
      referencedColumns: ["id"]
    }
                  ]
                },"users": {
                  Row: {
                    "created_at": string,"deleted_at": string | null,"email": string,"email_canonical": string | null,"id": string,"locale": Database["public"]['Enums']["app_locale"],"updated_at": string,"verified_at": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"deleted_at"?: string | null,"email": string,"email_canonical"?: never,"id": string,"locale"?: Database["public"]['Enums']["app_locale"],"updated_at"?: string,"verified_at"?: string | null
                  }
                  Update: {
                    "created_at"?: string,"deleted_at"?: string | null,"email"?: string,"email_canonical"?: never,"id"?: string,"locale"?: Database["public"]['Enums']["app_locale"],"updated_at"?: string,"verified_at"?: string | null
                  }
                  Relationships: [
                    
                  ]
                },"winner_entry_reminders": {
                  Row: {
                    "sent_at": string,"stage": Database["public"]['Enums']["winner_entry_reminder_stage"],"tournament_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "sent_at"?: string,"stage": Database["public"]['Enums']["winner_entry_reminder_stage"],"tournament_id": string
                  }
                  Update: {
                    "sent_at"?: string,"stage"?: Database["public"]['Enums']["winner_entry_reminder_stage"],"tournament_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "winner_entry_reminders_tournament_id_fkey"
      columns: ["tournament_id"]
isOneToOne: false
      referencedRelation: "tournaments"
      referencedColumns: ["id"]
    }
                  ]
                }
          }
          Views: {
            "active_registrations": {
                  Row: {
                    "cancellation_reason": Database["public"]['Enums']["registration_cancellation_reason"] | null,"cancelled_at": string | null,"confirmed_at": string | null,"created_at": string,"current_payment_id": number | null,"entry_fee_id": number,"id": string,"player_id": string | null,"status": Database["public"]['Enums']["registration_status"],"tournament_id": string
                  }
                  ComputedFields: never
                  Relationships: [
                    {
      foreignKeyName: "registrations_current_payment_id_fkey"
      columns: ["current_payment_id"]
isOneToOne: false
      referencedRelation: "payments"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "registrations_player_id_fkey"
      columns: ["player_id"]
isOneToOne: false
      referencedRelation: "players"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "registrations_tournament_id_entry_fee_id_fkey"
      columns: ["tournament_id","entry_fee_id"]
isOneToOne: false
      referencedRelation: "tournament_entry_fees"
      referencedColumns: ["tournament_id","id"]
    },{
      foreignKeyName: "registrations_tournament_id_fkey"
      columns: ["tournament_id"]
isOneToOne: false
      referencedRelation: "tournaments"
      referencedColumns: ["id"]
    }
                  ]
                },"current_fide_ratings": {
                  Row: {
                    "blitz": number | null,"id": number,"month": string,"rapid": number | null,"standard": number | null,"updated_at": string
                  }
                  ComputedFields: never
                  Relationships: [
                    {
      foreignKeyName: "fide_ratings_id_fkey"
      columns: ["id"]
isOneToOne: false
      referencedRelation: "fide_players"
      referencedColumns: ["id"]
    }
                  ]
                },"current_national_ratings": {
                  Row: {
                    "country": string,"id": number,"month": string,"rating": number | null,"updated_at": string
                  }
                  ComputedFields: never
                  Relationships: [
                    {
      foreignKeyName: "national_ratings_id_country_fkey"
      columns: ["id","country"]
isOneToOne: false
      referencedRelation: "national_players"
      referencedColumns: ["id","country"]
    }
                  ]
                },"tournament_payout_summary": {
                  Row: {
                    "effective_platform_fee_cents": number | null,"net_collected_cents": number | null,"net_payout_cents": number | null,"net_revenue_cents": number | null,"organization_id": string,"total_adjustment_cents": number | null,"total_charged_back_cents": number | null,"total_payouts_cents": number | null,"total_refunded_cents": number | null,"total_registration_cents": number | null,"tournament_id": string
                  }
                  ComputedFields: never
                  Relationships: [
                    {
      foreignKeyName: "checkout_attempts_tournament_id_fkey"
      columns: ["tournament_id"]
isOneToOne: false
      referencedRelation: "tournaments"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "ledger_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "ledger_tournament_id_fkey"
      columns: ["tournament_id"]
isOneToOne: false
      referencedRelation: "tournaments"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "payments_tournament_id_fkey"
      columns: ["tournament_id"]
isOneToOne: false
      referencedRelation: "tournaments"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "tournaments_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    }
                  ]
                }
          }
          Functions: {
            "accept_helper_invitation":
{ Args: { "p_helper_user_id": string,"p_terms_version": string,"p_token_hash": string }; Returns: Json
                           },
"accept_account_handover":
{ Args: { "p_auth_user_id": string,"p_terms_version": string,"p_token_hash": string }; Returns: string
                           },
"accept_organization_invitation":
{ Args: { "p_token_hash": string,"p_user_id": string }; Returns: Json
                           },
"accept_organization_invitation_by_id":
{ Args: { "p_invitation_id": string,"p_user_id": string }; Returns: Json
                           },
"accept_payout_nomination":
{ Args: { "p_tournament_id": string,"p_user_id": string }; Returns: Json
                           },
"anonymise_jsonb_except":
{ Args: { "p_data": Json,"p_keep": (string)[] }; Returns: Json
                           },
"app_player_id":
{ Args: Record<PropertyKey, never>; Returns: string
                           },
"assert_email_shaped":
{ Args: { "p_email": string }; Returns: undefined
                           },
"assert_global_permission":
{ Args: { "p_code"?: string,"p_permission": string,"p_user_id": string }; Returns: undefined
                           },
"assert_org_entity_documents":
{ Args: { "p_document_count": number,"p_entity_type": Database["public"]['Enums']["org_entity_type"],"p_registration_number": string }; Returns: string
                           },
"assert_org_name_available":
{ Args: { "p_except_org_id"?: string,"p_name": string }; Returns: undefined
                           },
"assert_org_permission":
{ Args: { "p_code"?: string,"p_org_id": string,"p_permission": string,"p_user_id": string }; Returns: undefined
                           },
"assert_organization_single_owner":
{ Args: { "p_org_id": string }; Returns: undefined
                           },
"assert_participant_not_self_managed_minor":
{ Args: { "p_player_id": string }; Returns: undefined
                           },
"assert_payer_acts_for":
{ Args: { "p_participant_id": string,"p_payer_user_id": string }; Returns: undefined
                           },
"assert_tournament_capacity":
{ Args: { "p_exclude_registration_id"?: string,"p_tournament_id": string }; Returns: undefined
                           },
"audit_logs_storage":
{ Args: Record<PropertyKey, never>; Returns: {
              "estimated_rows": number,"total_bytes": number
            }[]
                           },
"available_payout_cents":
{ Args: { "p_exclude_payout_id"?: string,"p_exclude_request_id"?: number,"p_tournament_id": string }; Returns: number
                           },
"available_prize_pool_cents":
{ Args: { "p_exclude_award_id"?: string,"p_tournament_id": string }; Returns: number
                           },
"book_prize_return":
{ Args: { "p_amount_cents": number,"p_payment_method": string,"p_tournament_id": string }; Returns: string
                           },
"can_act_for":
{ Args: { "p_player_id": string }; Returns: boolean
                           },
"cancel_commission_change":
{ Args: { "p_admin_id": string,"p_change_id": number }; Returns: {
              "cancelled_at": string | null,
"cancelled_by": string | null,
"created_at": string,
"created_by": string | null,
"effective_at": string,
"id": number,
"min_cents": number,
"plan": Database["public"]['Enums']["pricing_plan"],
"rate": number
            }
                          SetofOptions: {
        from: "*"
        to: "commission_rates"
        isOneToOne: true
        isSetofReturn: false
      } },
"cancel_unfunded_tournament":
{ Args: { "p_tournament_id": string }; Returns: boolean
                           },
"canonical_email":
{ Args: { "p_email": string }; Returns: string
                           },
"charged_back_registrations":
{ Args: { "p_tournament_ids": (string)[] }; Returns: {
              "dispute_lost": boolean,"registration_id": string
            }[]
                           },
"checkout_hold_interval":
{ Args: Record<PropertyKey, never>; Returns: string
                           },
"choose_reschedule_option":
{ Args: { "p_actor_id": string,"p_choice": Database["public"]['Enums']["reschedule_choice"],"p_registration_id": string }; Returns: Json
                           },
"claim_funding_reminder":
{ Args: { "p_tournament_id": string }; Returns: boolean
                           },
"claim_guardianship_age_out_notices":
{ Args: { "p_grace_days": number,"p_notice_days": number }; Returns: {
              "access_ends_on": string,"dependent_player_id": string,"guardian_user_id": string,"guardianship_id": string,"stage": Database["public"]['Enums']["guardianship_age_out_stage"],"turns_18_on": string
            }[]
                           },
"claim_payout_send":
{ Args: { "p_payout_id": string }; Returns: string
                           },
"claim_prize_award_send":
{ Args: { "p_award_id": string }; Returns: string
                           },
"claim_prize_return_fire":
{ Args: { "p_min_age": string,"p_return_id": string }; Returns: Json
                           },
"claim_refund_fire":
{ Args: { "p_min_age": string,"p_refund_id": number }; Returns: Json
                           },
"claim_winner_entry_reminders":
{ Args: Record<PropertyKey, never>; Returns: {
              "end_date": string,"name": string,"organization_id": string,"stage": Database["public"]['Enums']["winner_entry_reminder_stage"],"tournament_id": string,"winners_missing": number
            }[]
                           },
"close_chargeback":
{ Args: { "p_admin_id": string,"p_chargeback_id": number }; Returns: string
                           },
"close_unreviewed_early_payout_requests":
{ Args: never; Returns: (number)[]
                           },
"commission_rate_at":
{ Args: { "p_at": string,"p_plan": Database["public"]['Enums']["pricing_plan"] }; Returns: {
              "cancelled_at": string | null,
"cancelled_by": string | null,
"created_at": string,
"created_by": string | null,
"effective_at": string,
"id": number,
"min_cents": number,
"plan": Database["public"]['Enums']["pricing_plan"],
"rate": number
            }
                          SetofOptions: {
        from: "*"
        to: "commission_rates"
        isOneToOne: true
        isSetofReturn: false
      } },
"compute_registration_amounts":
{ Args: { "p_amount_cents": number,"p_commission_min_cents": number,"p_commission_rate": number }; Returns: Record<string, unknown>
                           },
"count_taken_seats":
{ Args: { "p_exclude_registration_id"?: string,"p_tournament_id": string }; Returns: number
                           },
"create_dependent":
{ Args: { "p_basis": Database["public"]['Enums']["guardianship_basis"],"p_contact_email"?: string,"p_date_of_birth": string,"p_first_name": string,"p_gender"?: Database["public"]['Enums']["gender"],"p_guardian_user_id": string,"p_last_name": string,"p_nationality"?: string,"p_relationship": Database["public"]['Enums']["guardianship_relationship"],"p_terms_version": string }; Returns: Json
                           },
"create_helper_invitation":
{ Args: { "p_email": string,"p_player_user_id": string,"p_relationship": Database["public"]['Enums']["guardianship_relationship"],"p_token_hash": string }; Returns: Json
                           },
"create_organization_application":
{ Args: { "p_agreement_version": string,"p_created_by": string,"p_description"?: string,"p_documents": Json,"p_email": string,"p_entity_type": Database["public"]['Enums']["org_entity_type"],"p_links"?: Json,"p_name": string,"p_past_tournament_refs"?: string,"p_phone"?: string,"p_registered_name": string,"p_registration_number"?: string }; Returns: Json
                           },
"create_organization_invitation":
{ Args: { "p_email": string,"p_invited_by": string,"p_org_id": string,"p_role": string,"p_token_hash": string }; Returns: Json
                           },
"current_fide_rating":
{ Args: { "": Database["public"]['Tables']["players"]['Row'] }; Returns: { error: true } & "the function public.current_fide_rating with parameter or with a single unnamed json/jsonb parameter, but no matches were found in the schema cache"
                          SetofOptions: {
        from: "players"
        to: "fide_ratings"
        isOneToOne: true
        isSetofReturn: true
      } },
"current_mcf_rating":
{ Args: { "": Database["public"]['Tables']["players"]['Row'] }; Returns: { error: true } & "the function public.current_mcf_rating with parameter or with a single unnamed json/jsonb parameter, but no matches were found in the schema cache"
                          SetofOptions: {
        from: "players"
        to: "national_ratings"
        isOneToOne: true
        isSetofReturn: true
      } },
"current_organizer_agreement_version":
{ Args: Record<PropertyKey, never>; Returns: string
                           },
"declared_prize_amount_cents":
{ Args: { "p_category": string,"p_place": string,"p_prizes": Json }; Returns: number
                           },
"declared_prize_funders":
{ Args: { "p_prizes": Json }; Returns: {
              "amount_cents": number,"funder_key": string,"funder_name": string
            }[]
                           },
"declared_prize_total_cents":
{ Args: { "p_prizes": Json }; Returns: number
                           },
"declares_prizes":
{ Args: { "p_tournament_id": string }; Returns: boolean
                           },
"decline_helper_invitation":
{ Args: { "p_token_hash": string }; Returns: Json
                           },
"decline_organization_invitation":
{ Args: { "p_token_hash": string,"p_user_id"?: string }; Returns: Json
                           },
"decline_organization_invitation_by_id":
{ Args: { "p_invitation_id": string,"p_require_invitee"?: boolean,"p_user_id": string }; Returns: Json
                           },
"decline_payout_nomination":
{ Args: { "p_tournament_id": string,"p_user_id": string }; Returns: Json
                           },
"early_payout_cap":
{ Args: { "p_exclude_request_id"?: number,"p_tournament_id": string }; Returns: {
              "available_cents": number,"cap_cents": number,"ceiling_cents": number,"early_committed_cents": number,"live_refund_cents": number,"max_pct": number,"net_revenue_cents": number,"paid_payouts_cents": number
            }[]
                           },
"early_payout_problem":
{ Args: { "p_exclude_request_id"?: number,"p_tournament_id": string }; Returns: string
                           },
"eighteenth_birthday":
{ Args: { "p_date_of_birth": string }; Returns: string
                           },
"email_registered":
{ Args: { "p_email": string }; Returns: boolean
                           },
"end_aged_out_minor_guardianships":
{ Args: { "p_grace_days": number }; Returns: {
              "dependent_player_id": string,"guardian_user_id": string,"guardianship_id": string,"turns_18_on": string
            }[]
                           },
"end_helper_guardianship":
{ Args: { "p_guardianship_id": string,"p_user_id": string }; Returns: Json
                           },
"enter_prize_award":
{ Args: { "p_amount_cents": number,"p_category": string,"p_entered_by": string,"p_place": string,"p_player_id": string,"p_tournament_id": string }; Returns: string
                           },
"entry_fees_without_validity":
{ Args: { "p_fees": Json }; Returns: Json
                           },
"expire_stale_pending_payments":
{ Args: { "p_player_id"?: string,"p_registration_id"?: string,"p_tournament_id"?: string }; Returns: {
              "registration_id": string
            }[]
                           },
"forfeit_expired_prize_awards":
{ Args: { "p_now"?: string }; Returns: {
              "amount_cents": number,"award_id": string,"tournament_id": string
            }[]
                           },
"get_participant_counts":
{ Args: { "tournament_ids": (string)[] }; Returns: {
              "count": number,"tournament_id": string
            }[]
                           },
"has_global_permission":
{ Args: { "p_permission": string }; Returns: boolean
                           },
"has_global_permission_for_user":
{ Args: { "p_permission": string,"p_user_id": string }; Returns: boolean
                           },
"has_org_permission":
{ Args: { "p_org_id": string,"p_permission": string }; Returns: boolean
                           },
"has_org_permission_for_user":
{ Args: { "p_org_id": string,"p_permission": string,"p_user_id": string }; Returns: boolean
                           },
"has_sensitive_data_consent":
{ Args: { "p_category": Database["public"]['Enums']["sensitive_data_category"],"p_player_id": string }; Returns: boolean
                           },
"is_declared_prize":
{ Args: { "p_category": string,"p_place": string,"p_prizes": Json }; Returns: boolean
                           },
"is_org_member":
{ Args: { "p_org_id": string }; Returns: boolean
                           },
"is_payment_charged_back":
{ Args: { "p_payment_id": number }; Returns: boolean
                           },
"list_admin_payout_candidates":
{ Args: Record<PropertyKey, never>; Returns: {
              "available_cents": number,"block_reason": string,"end_date": string,"is_beneficiary": boolean,"organizing_organization": string,"recipient_organization": string,"recipient_organization_id": string,"recipient_problem": string,"tournament_id": string,"tournament_name": string
            }[]
                           },
"list_chargebacks":
{ Args: { "p_tournament_id"?: string }; Returns: {
              "amount_cents": number,"booked_cents": number,"id": number,"opened_at": string,"organization_name": string,"organizer_loss_cents": number,"payer_name": string,"payment_method": string,"player_names": (string)[],"resolved_at": string,"shortfall_cents": number,"status": Database["public"]['Enums']["chargeback_status"],"tournament_id": string,"tournament_name": string
            }[]
                           },
"list_global_permission_holders":
{ Args: { "p_permission": string }; Returns: {
              "email": string,"first_name": string,"user_id": string
            }[]
                           },
"list_organization_payout_overview":
{ Args: { "p_org_id": string }; Returns: {
              "available_cents": number,"early_payout_cap_cents": number,"early_payout_problem": string,"early_requests_used": number,"is_beneficiary": boolean,"net_revenue_cents": number,"organizing_organization": string,"organizing_organization_id": string,"paid_payouts_cents": number,"recipient_organization": string,"recipient_organization_id": string,"recipient_problem": string,"tournament_id": string,"tournament_name": string,"tournament_status": Database["public"]['Enums']["tournament_status"]
            }[]
                           },
"list_payable_tournaments":
{ Args: { "p_as_of"?: string,"p_hold_days": number,"p_max_failures"?: number,"p_min_cents": number }; Returns: {
              "available_cents": number,"end_instant": string,"recipient_organization_id": string,"tournament_id": string,"tournament_name": string
            }[]
                           },
"list_payout_nominations":
{ Args: { "p_org_id": string }; Returns: {
              "end_date": string,"organizing_organization": string,"pending": boolean,"start_date": string,"status": Database["public"]['Enums']["tournament_status"],"timezone": string,"tournament_id": string,"tournament_name": string
            }[]
                           },
"list_prize_pool_return_candidates":
{ Args: Record<PropertyKey, never>; Returns: string[]
                           },
"list_prize_returns":
{ Args: { "p_min_age": string }; Returns: {
              "amount_cents": number,"chip_purchase_id": string,"failed_at": string,"fire_due": boolean,"funder_email": string,"funder_name": string,"last_fired_at": string,"manual_reference": string,"processed_at": string,"queued_at": string,"reason": Database["public"]['Enums']["prize_return_reason"],"return_id": string,"tournament_id": string,"tournament_name": string
            }[]
                           },
"list_stuck_refunds":
{ Args: { "p_min_age": string }; Returns: {
              "amount_cents": number,"created_at": string,"failed_at": string,"last_fired_at": string,"original_chip_purchase_id": string,"payer_email": string,"payer_name": string,"refund_id": number,"registration_id": string,"tournament_id": string,"tournament_name": string
            }[]
                           },
"list_unfired_cancellation_refunds":
{ Args: { "p_limit": number,"p_min_age": string }; Returns: {
              "created_at": string,"refund_id": number,"tournament_id": string
            }[]
                           },
"list_unfired_prize_returns":
{ Args: { "p_limit": number,"p_min_age": string }; Returns: {
              "queued_at": string,"return_id": string,"tournament_id": string
            }[]
                           },
"min_paid_entry_cents":
{ Args: never; Returns: number
                           },
"minor_guardianship_aged_out":
{ Args: { "p_basis": Database["public"]['Enums']["guardianship_basis"],"p_date_of_birth": string }; Returns: boolean
                           },
"nominate_payout_beneficiary":
{ Args: { "p_beneficiary_org_id": string,"p_tournament_id": string,"p_user_id": string }; Returns: Json
                           },
"oku_verified":
{ Args: { "": Database["public"]['Tables']["players"]['Row'] }; Returns: boolean
                           },
"organization_documents_due_for_purge":
{ Args: { "p_limit"?: number,"p_now"?: string }; Returns: {
              "document_id": string,"organization_id": string,"storage_path": string
            }[]
                           },
"payout_failures_in_a_row":
{ Args: { "p_bank_acc_id": string,"p_tournament_id": string }; Returns: number
                           },
"payout_recipient_problem":
{ Args: { "p_org_id": string }; Returns: string
                           },
"pending_organization_invitations_for_user":
{ Args: { "p_user_id": string }; Returns: {
              "email": string,
"expires_at": string,
"id": string,
"invited_by": string | null,
"organization_id": string,
"responded_at": string | null,
"revoked_at": string | null,
"revoked_by": string | null,
"role_id": number,
"sent_at": string,
"status": Database["public"]['Enums']["invitation_status"],
"token_hash": string
            }[]
                          SetofOptions: {
        from: "*"
        to: "organization_invitations"
        isOneToOne: false
        isSetofReturn: true
      } },
"player_account_is_deleted":
{ Args: { "p_player_id": string }; Returns: boolean
                           },
"prize_claim_deadline":
{ Args: { "p_tournament_id": string }; Returns: string
                           },
"prize_funding_charged_back_cents":
{ Args: { "p_prize_funding_id": string }; Returns: number
                           },
"prize_payees":
{ Args: { "p_winners": (string)[] }; Returns: {
              "payee_player_id": string,"reason": Database["public"]['Enums']["prize_payee_reason"],"winner_player_id": string
            }[]
                           },
"prize_pool_blocks_registration":
{ Args: { "p_tournament_id": string }; Returns: boolean
                           },
"prize_pool_position":
{ Args: { "p_tournament_id": string }; Returns: {
              "available_cents": number,"balance_cents": number,"declared_cents": number,"distribution": string,"forfeited_cents": number,"fully_funded": boolean,"funded_cents": number,"paid_out_cents": number,"pending_review_cents": number,"reserved_cents": number,"returned_cents": number,"returning_cents": number
            }[]
                           },
"prize_pool_returnable":
{ Args: { "p_tournament_id": string }; Returns: {
              "reason": Database["public"]['Enums']["prize_return_reason"],"returnable_cents": number
            }[]
                           },
"prize_returns_in_flight_cents":
{ Args: { "p_tournament_id": string }; Returns: number
                           },
"prune_audit_logs":
{ Args: { "p_dry_run"?: boolean,"p_limit"?: number }; Returns: {
              "audited_table": string,"deleted": number,"eligible": number
            }[]
                           },
"purge_account_audit_logs":
{ Args: { "p_user_id": string }; Returns: {
              "changed_by_cleared": number,"rows_anonymised": number,"rows_deleted": number
            }[]
                           },
"queue_payout":
{ Args: { "p_amount_cents": number,"p_early_payout_request_id"?: number,"p_requested_by": string,"p_tournament_id": string }; Returns: string
                           },
"queue_prize_pool_return":
{ Args: { "p_tournament_id": string }; Returns: Json
                           },
"reconcile_prize_funding_requests":
{ Args: { "p_actor"?: string,"p_tournament_id": string }; Returns: Json
                           },
"record_chargeback":
{ Args: { "p_amount_cents": number,"p_chip_payment_id": string,"p_chip_purchase_id": string,"p_payment_method"?: string }; Returns: Json
                           },
"record_chargeback_reversal":
{ Args: { "p_chip_payment_id": string,"p_chip_purchase_id": string }; Returns: Json
                           },
"record_manual_prize_return":
{ Args: { "p_admin_id": string,"p_min_age": string,"p_reference": string,"p_return_id": string }; Returns: Json
                           },
"record_out_of_band_refund":
{ Args: { "p_amount_cents": number,"p_chip_purchase_id": string,"p_chip_refund_id": string }; Returns: Json
                           },
"record_payout_adjustment":
{ Args: { "p_admin_id": string,"p_amount_cents": number,"p_reference": string,"p_tournament_id": string }; Returns: Json
                           },
"record_sensitive_data_consent":
{ Args: { "p_category": Database["public"]['Enums']["sensitive_data_category"],"p_granted": boolean,"p_player_id": string,"p_recorded_by"?: string,"p_version"?: string }; Returns: boolean
                           },
"record_tournament_winner":
{ Args: { "p_entered_by": string,"p_player_id": string,"p_prize_id": string,"p_tournament_id": string }; Returns: string
                           },
"redact_audit_snapshot":
{ Args: { "p_data": Json,"p_table_name": string }; Returns: Json
                           },
"redact_jsonb_columns":
{ Args: { "p_cols": (string)[],"p_data": Json }; Returns: Json
                           },
"redact_jsonb_filenames":
{ Args: { "p_cols": (string)[],"p_data": Json }; Returns: Json
                           },
"refund_fire_due":
{ Args: { "p_last_fired_at": string,"p_min_age": string }; Returns: boolean
                           },
"registration_was_paid":
{ Args: { "p_registration_id": string }; Returns: boolean
                           },
"release_funded_tournament":
{ Args: { "p_tournament_id": string }; Returns: boolean
                           },
"remove_tournament_winner":
{ Args: { "p_prize_id": string,"p_removed_by": string,"p_tournament_id": string }; Returns: undefined
                           },
"replace_tournament_entry_fees":
{ Args: { "p_fees": Json,"p_tournament_id": string,"p_user_id": string }; Returns: {
              "amount_cents": number,
"created_at": string,
"early_bird_discount_cents": number | null,
"early_bird_until": string | null,
"id": number,
"late_fee_cents": number | null,
"late_from": string | null,
"max_age": number | null,
"max_rating": number | null,
"min_age": number | null,
"min_rating": number | null,
"nationality": string | null,
"tier": Database["public"]['Enums']["entry_fee_tier"],
"titles": Database["public"]['Enums']["chess_title"][] | null,
"tournament_id": string
            }[]
                          SetofOptions: {
        from: "*"
        to: "tournament_entry_fees"
        isOneToOne: false
        isSetofReturn: true
      } },
"replace_tournament_prizes":
{ Args: { "p_categories": Json,"p_tournament_id": string,"p_user_id": string }; Returns: number
                           },
"replace_tournament_schedule":
{ Args: { "p_items": Json,"p_tournament_id": string,"p_user_id": string }; Returns: number
                           },
"request_early_payout":
{ Args: { "p_amount_cents": number,"p_reason": string,"p_tournament_id": string,"p_user_id": string }; Returns: number
                           },
"resubmit_organization_application":
{ Args: { "p_agreement_version": string,"p_description"?: string,"p_email": string,"p_entity_type": Database["public"]['Enums']["org_entity_type"],"p_keep_document_ids": (string)[],"p_links"?: Json,"p_name": string,"p_new_documents": Json,"p_org_id": string,"p_past_tournament_refs"?: string,"p_phone"?: string,"p_registered_name": string,"p_registration_number"?: string,"p_user_id": string }; Returns: Json
                           },
"results_final_on":
{ Args: { "p_end_date": string }; Returns: string
                           },
"review_bank_account_name":
{ Args: { "p_action": string,"p_bank_account_id": string,"p_note": string,"p_reviewer_id": string }; Returns: Json
                           },
"review_organization_application":
{ Args: { "p_action": string,"p_org_id": string,"p_review_note": string,"p_reviewer_id": string,"p_sports_body_verified"?: boolean }; Returns: Json
                           },
"review_payout_request":
{ Args: { "p_action": string,"p_request_id": number,"p_review_note": string,"p_reviewer_id": string }; Returns: Json
                           },
"review_prize_award":
{ Args: { "p_action": string,"p_award_id": string,"p_rejection_reason": string,"p_reviewer_id": string }; Returns: Json
                           },
"review_tournament_cancellation":
{ Args: { "p_action": string,"p_request_id": number,"p_review_note": string,"p_reviewer_id": string }; Returns: Json
                           },
"review_tournament_reschedule":
{ Args: { "p_action": string,"p_request_id": number,"p_review_note": string,"p_reviewer_id": string }; Returns: Json
                           },
"revoke_dependent":
{ Args: { "p_dependent_player_id": string,"p_guardian_user_id": string }; Returns: Json
                           },
"revoke_helper_invitation":
{ Args: { "p_invitation_id": string,"p_player_user_id": string }; Returns: Json
                           },
"revoke_organization_invitation":
{ Args: { "p_invitation_id": string,"p_org_id": string,"p_user_id": string }; Returns: Json
                           },
"schedule_commission_change":
{ Args: { "p_admin_id": string,"p_effective_at": string,"p_min_cents": number,"p_plan": Database["public"]['Enums']["pricing_plan"],"p_rate": number }; Returns: {
              "cancelled_at": string | null,
"cancelled_by": string | null,
"created_at": string,
"created_by": string | null,
"effective_at": string,
"id": number,
"min_cents": number,
"plan": Database["public"]['Enums']["pricing_plan"],
"rate": number
            }
                          SetofOptions: {
        from: "*"
        to: "commission_rates"
        isOneToOne: true
        isSetofReturn: false
      } },
"search_archived_tournaments":
{ Args: { "p_format"?: string,"p_limit"?: number,"p_offset"?: number,"p_query"?: string,"p_state"?: string,"p_year"?: number }; Returns: {
              "base_minutes": number,"delay_seconds": number,"end_date": string,"format": Database["public"]['Enums']["tournament_format"],"id": string,"increment_seconds": number,"is_fide_rated": boolean,"is_national_rated": boolean,"name": string,"organization_name": string,"rounds": number,"slug": string,"start_date": string,"time_control_category": Database["public"]['Enums']["time_control_category"],"timezone": string,"total_count": number,"venue_city": string,"venue_country": string,"venue_name": string,"venue_state": string
            }[]
                           },
"self_managed_minor":
{ Args: { "p_player_id": string }; Returns: boolean
                           },
"set_organization_bank_account":
{ Args: { "p_account_holder": string,"p_account_number": string,"p_actor_id": string,"p_bank_code": string,"p_bank_name": string,"p_org_id": string }; Returns: Json
                           },
"set_organization_pricing_plan":
{ Args: { "p_admin_id": string,"p_organization_id": string,"p_plan": Database["public"]['Enums']["pricing_plan"] }; Returns: Json
                           },
"set_organization_registered_name":
{ Args: { "p_name": string,"p_org_id": string }; Returns: undefined
                           },
"set_prize_funder_contacts":
{ Args: { "p_contacts": Json,"p_tournament_id": string }; Returns: number
                           },
"settle_bank_account_verification":
{ Args: { "p_bank_account_id": string,"p_bank_holder_name"?: string,"p_chip_bank_account_id": number,"p_name_matched"?: boolean,"p_reason"?: string,"p_verified": boolean }; Returns: Json
                           },
"settle_checkout_attempt":
{ Args: { "p_amount_cents"?: number,"p_checkout_attempt_id": string,"p_paid": boolean,"p_payment_method"?: string }; Returns: Json
                           },
"settle_payout":
{ Args: { "p_amount_cents"?: number,"p_chip_send_instruction_id": number,"p_failure_reason"?: string,"p_paid": boolean,"p_payout_id": string,"p_receipt_url"?: string }; Returns: Json
                           },
"settle_prize_award":
{ Args: { "p_amount_cents"?: number,"p_award_id": string,"p_chip_send_instruction_id": number,"p_failure_reason"?: string,"p_paid": boolean,"p_receipt_url"?: string }; Returns: Json
                           },
"settle_prize_funding":
{ Args: { "p_amount_cents"?: number,"p_funding_id": string,"p_paid": boolean,"p_payment_method"?: string }; Returns: Json
                           },
"settle_prize_return":
{ Args: { "p_chip_refund_id": string,"p_paid": boolean,"p_payment_method"?: string,"p_return_id": string }; Returns: Json
                           },
"settle_refund":
{ Args: { "p_chip_refund_id": string,"p_paid": boolean,"p_refund_id": number }; Returns: Json
                           },
"shift_entry_fee_validity":
{ Args: { "p_days": number,"p_fees": Json }; Returns: Json
                           },
"start_account_handover":
{ Args: { "p_dependent_player_id": string,"p_email": string,"p_guardian_user_id": string,"p_token_hash": string }; Returns: Json
                           },
"start_checkout":
{ Args: { "p_items": Json,"p_payer_user_id": string,"p_shown_total_cents"?: number,"p_tournament_id": string }; Returns: Json
                           },
"tournament_end_instant":
{ Args: { "p_tournament_id": string }; Returns: string
                           },
"tournament_is_archived":
{ Args: { "p_end_date": string,"p_timezone": string }; Returns: boolean
                           },
"tournament_payout_block_reason":
{ Args: { "p_tournament_id": string }; Returns: string
                           },
"tournament_payout_recipient":
{ Args: { "p_tournament_id": string }; Returns: string
                           },
"tournament_start_instant":
{ Args: { "p_tournament_id": string }; Returns: string
                           },
"tournaments_awaiting_winners":
{ Args: { "p_organization_id": string }; Returns: {
              "end_date": string,"name": string,"organization_id": string,"tournament_id": string,"venue_today": string,"winners_missing": number
            }[]
                           },
"update_tournament":
{ Args: { "p_columns": Json,"p_fees"?: Json,"p_prizes"?: Json,"p_schedule"?: Json,"p_tournament_id": string,"p_user_id": string }; Returns: {
              "age_cutoff": Database["public"]['Enums']["age_cutoff"] | null,
"base_minutes": number,
"created_at": string,
"delay_seconds": number,
"description": string | null,
"end_date": string | null,
"format": Database["public"]['Enums']["tournament_format"] | null,
"gender": Database["public"]['Enums']["gender"] | null,
"id": string,
"increment_seconds": number,
"is_fide_rated": boolean,
"is_national_rated": boolean,
"max_age": number | null,
"max_participants": number | null,
"max_rating": number | null,
"min_age": number | null,
"name": string,
"nationality": string | null,
"organization_id": string,
"published_at": string | null,
"registration_closed_at": string | null,
"registration_deadline": string | null,
"rounds": number | null,
"slug": string | null,
"start_date": string | null,
"status": Database["public"]['Enums']["tournament_status"],
"time_control_category": Database["public"]['Enums']["time_control_category"] | null,
"timezone": string,
"updated_at": string,
"venue_city": string | null,
"venue_country": string,
"venue_name": string | null,
"venue_state": string | null
            }[]
                          SetofOptions: {
        from: "*"
        to: "tournaments"
        isOneToOne: false
        isSetofReturn: true
      } },
"withdraw_prize_award":
{ Args: { "p_award_id": string,"p_tournament_id": string,"p_withdrawn_by": string }; Returns: Json
                           }
          }
          Enums: {
            "age_cutoff": "january_1"|"birthday"|"december_31","app_locale": "en"|"ms","approval_status": "pending"|"approved"|"rejected","audit_action": "INSERT"|"UPDATE"|"DELETE","bank_account_status": "pending"|"verified"|"rejected"|"name_mismatch","chargeback_status": "open"|"reversed"|"lost","chess_title": "GM"|"WGM"|"IM"|"WIM"|"FM"|"WFM"|"CM"|"WCM","entry_fee_tier": "standard"|"titled_players"|"rating_based"|"age_based"|"nationality"|"oku","gender": "male"|"female","guardianship_age_out_stage": "upcoming"|"turned_18"|"ended","guardianship_authorisation_method": "player_invite"|"guardian_attestation","guardianship_basis": "minor"|"authorised","guardianship_relationship": "parent"|"legal_guardian"|"carer"|"coach"|"other","guardianship_status": "active"|"revoked"|"claimed","id_type": "nric"|"passport","invitation_status": "pending"|"accepted"|"declined"|"revoked","ledger_entry_type": "checkout"|"refund"|"payout"|"chargeback"|"chargeback_reversal"|"adjustment"|"gateway_fee","org_entity_type": "sports_body"|"company"|"society"|"institution"|"independent","payment_status": "pending"|"paid"|"failed","payout_status": "pending"|"processing"|"paid"|"failed","player_status": "active"|"inactive","pricing_plan": "standard"|"sports_body","prize_item": "trophy"|"medal"|"certificate"|"other","prize_payee_reason": "winner"|"guardian_of_minor","prize_return_reason": "tournament_cancelled"|"not_awarded","refund_reason": "tournament_cancelled"|"tournament_rescheduled"|"chip_dashboard"|"duplicate_payment","registration_cancellation_reason": "payment_failed"|"payment_expired"|"checkout_superseded","registration_status": "pending_payment"|"confirmed"|"cancelled"|"withdrawn","reschedule_choice": "keep"|"refund","role_scope": "global"|"organization","sensitive_data_category": "health","time_control_category": "classical"|"rapid"|"blitz","tournament_format": "swiss"|"round_robin"|"knockout","tournament_status": "draft"|"published"|"cancelled","winner_entry_reminder_stage": "first"|"second"
          }
          CompositeTypes: {
            [_ in never]: never
          }
        }
}

type DatabaseWithoutInternals = Omit<Database, '__InternalSupabase'>

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never = never
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
  ? (DefaultSchema["Tables"] & DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
      Row: infer R
    }
    ? R
    : never
  : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
  ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
      Insert: infer I
    }
    ? I
    : never
  : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
  ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
      Update: infer U
    }
    ? U
    : never
  : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never = never
> = DefaultSchemaEnumNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
  ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
  : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never = never
> = PublicCompositeTypeNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
  ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
  : never

export const Constants = {
  "public": {
          Enums: {
            "age_cutoff": ["january_1", "birthday", "december_31"],"app_locale": ["en", "ms"],"approval_status": ["pending", "approved", "rejected"],"audit_action": ["INSERT", "UPDATE", "DELETE"],"bank_account_status": ["pending", "verified", "rejected", "name_mismatch"],"chargeback_status": ["open", "reversed", "lost"],"chess_title": ["GM", "WGM", "IM", "WIM", "FM", "WFM", "CM", "WCM"],"entry_fee_tier": ["standard", "titled_players", "rating_based", "age_based", "nationality", "oku"],"gender": ["male", "female"],"guardianship_age_out_stage": ["upcoming", "turned_18", "ended"],"guardianship_authorisation_method": ["player_invite", "guardian_attestation"],"guardianship_basis": ["minor", "authorised"],"guardianship_relationship": ["parent", "legal_guardian", "carer", "coach", "other"],"guardianship_status": ["active", "revoked", "claimed"],"id_type": ["nric", "passport"],"invitation_status": ["pending", "accepted", "declined", "revoked"],"ledger_entry_type": ["checkout", "refund", "payout", "chargeback", "chargeback_reversal", "adjustment", "gateway_fee"],"org_entity_type": ["sports_body", "company", "society", "institution", "independent"],"payment_status": ["pending", "paid", "failed"],"payout_status": ["pending", "processing", "paid", "failed"],"player_status": ["active", "inactive"],"pricing_plan": ["standard", "sports_body"],"prize_item": ["trophy", "medal", "certificate", "other"],"prize_payee_reason": ["winner", "guardian_of_minor"],"prize_return_reason": ["tournament_cancelled", "not_awarded"],"refund_reason": ["tournament_cancelled", "tournament_rescheduled", "chip_dashboard", "duplicate_payment"],"registration_cancellation_reason": ["payment_failed", "payment_expired", "checkout_superseded"],"registration_status": ["pending_payment", "confirmed", "cancelled", "withdrawn"],"reschedule_choice": ["keep", "refund"],"role_scope": ["global", "organization"],"sensitive_data_category": ["health"],"time_control_category": ["classical", "rapid", "blitz"],"tournament_format": ["swiss", "round_robin", "knockout"],"tournament_status": ["draft", "published", "cancelled"],"winner_entry_reminder_stage": ["first", "second"]
          }
        }
} as const
