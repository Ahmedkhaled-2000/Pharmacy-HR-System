import 'package:flutter/material.dart';

class OutstockWorkspaceModel {
  final String id;
  final String title;
  final String iconEmoji;
  final IconData iconData;
  final String badge;
  final String desc;
  final String role;
  final String? assignedBranchId;
  final String? assignedBranchName;
  final String categoryScope;
  final List<Color> gradientColors;

  const OutstockWorkspaceModel({
    required this.id,
    required this.title,
    required this.iconEmoji,
    required this.iconData,
    required this.badge,
    required this.desc,
    required this.role,
    this.assignedBranchId,
    this.assignedBranchName,
    this.categoryScope = 'all',
    this.gradientColors = const [Color(0xFF0D9488), Color(0xFF0F766E)],
  });
}
